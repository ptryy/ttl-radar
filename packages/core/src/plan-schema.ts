// A plan file is untrusted input: the user may have edited it, or it may come
// from someone else. validatePlan checks the shape and limits of every field
// and returns a fresh object that holds only the known fields.
//
// Restore acts on these fields only: network, networkPassphrase, contractId,
// the order of transactions and their keys, and inclusionFee. It reads entry
// state, fees and the footprint again from the network. Limits, byte counts,
// fees and the summary are shown to the user and never trusted for spending.
import { Networks, StrKey, xdr } from "@stellar/stellar-sdk";
import { parseStroops } from "./fees.js";
import type { NetworkLimits, NetworkName, Plan, PlanTransaction } from "./types.js";

export class PlanValidationError extends Error {
  override name = "PlanValidationError";
}

const PASSPHRASES: Record<NetworkName, string> = {
  mainnet: Networks.PUBLIC,
  testnet: Networks.TESTNET,
};
const KEY_SOURCES = ["key-file", "stellar-expert", "contract-only"] as const;
const BINDING = ["entries", "footprintEntries", "writeBytes", "readBytes", "txSize"] as const;
const LIMIT_FIELDS: Array<keyof NetworkLimits> = [
  "txMaxDiskReadEntries",
  "txMaxDiskReadBytes",
  "txMaxWriteLedgerEntries",
  "txMaxWriteBytes",
  "txMaxFootprintEntries",
  "txMaxSizeBytes",
  "contractDataEntrySizeBytes",
  "ledgerSeq",
];
const MAX_KEYS = 100_000;
const MAX_KEY_LENGTH = 2048;
// The transaction fee field is a 32-bit unsigned number.
const MAX_TX_FEE = 4_294_967_295n;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

function fail(path: string, why: string): never {
  throw new PlanValidationError(`plan ${path}: ${why}`);
}

function obj(v: unknown, path: string): Record<string, unknown> {
  if (typeof v !== "object" || v === null || Array.isArray(v)) fail(path, "must be an object");
  return v as Record<string, unknown>;
}

function int(v: unknown, path: string, min = 0): number {
  if (typeof v !== "number" || !Number.isSafeInteger(v) || v < min) fail(path, `must be a whole number >= ${min}`);
  return v;
}

function str(v: unknown, path: string): string {
  if (typeof v !== "string") fail(path, "must be a string");
  return v;
}

function stroops(v: unknown, path: string, max?: bigint): string {
  const s = str(v, path);
  let n: bigint;
  try {
    n = parseStroops(s);
  } catch {
    fail(path, "must be a whole number of stroops");
  }
  if (max !== undefined && n > max) fail(path, "is larger than one transaction fee can be");
  return s;
}

function oneOf<T extends string>(v: unknown, allowed: readonly T[], path: string): T {
  if (typeof v !== "string" || !allowed.includes(v as T)) fail(path, `must be one of ${allowed.join(", ")}`);
  return v as T;
}

/** Checks one key: persistent contract data of this contract, or contract code. */
function planKey(v: unknown, path: string, contractId: string): string {
  const s = str(v, path);
  if (s.length > MAX_KEY_LENGTH) fail(path, "is too long for a ledger key");
  let key: xdr.LedgerKey;
  try {
    key = xdr.LedgerKey.fromXDR(s, "base64");
  } catch {
    fail(path, "is not a ledger key in base64 XDR");
  }
  if (key.toXDR("base64") !== s) fail(path, "is not in canonical base64 XDR");
  const kind = key.switch().name;
  if (kind === "contractCode") return s;
  if (kind !== "contractData") fail(path, `is a ${kind} key, only contract data and code can be restored`);
  const cd = key.contractData();
  if (cd.durability().name !== "persistent") fail(path, "is not persistent, temporary entries cannot be restored");
  const addr = cd.contract();
  if (addr.switch().name !== "scAddressTypeContract") fail(path, "does not belong to a contract");
  const id = StrKey.encodeContract(Buffer.from(addr.contractId() as unknown as Uint8Array));
  if (id !== contractId) fail(path, `belongs to ${id}, not to ${contractId}`);
  return s;
}

interface KeyCounter {
  seen: Set<string>;
  total: number;
}

function keyList(v: unknown, path: string, contractId: string, counter: KeyCounter): string[] {
  if (!Array.isArray(v)) fail(path, "must be an array");
  if (counter.total + v.length > MAX_KEYS) fail(path, `brings the plan over ${MAX_KEYS} keys`);
  counter.total += v.length;
  return v.map((k, i) => {
    const s = planKey(k, `${path}[${i}]`, contractId);
    if (counter.seen.has(s)) fail(`${path}[${i}]`, "appears more than once in the plan");
    counter.seen.add(s);
    return s;
  });
}

function transaction(v: unknown, i: number, contractId: string, counter: KeyCounter): PlanTransaction {
  const path = `transactions[${i}]`;
  const t = obj(v, path);
  const keys = keyList(t.keys, `${path}.keys`, contractId, counter);
  if (keys.length === 0) fail(`${path}.keys`, "must not be empty");
  const tx: PlanTransaction = {
    index: int(t.index, `${path}.index`, 1),
    keys,
    entries: int(t.entries, `${path}.entries`, 1),
    writeBytes: int(t.writeBytes, `${path}.writeBytes`),
    readBytes: int(t.readBytes, `${path}.readBytes`),
    resourceFee: stroops(t.resourceFee, `${path}.resourceFee`, MAX_TX_FEE),
    inclusionFee: stroops(t.inclusionFee, `${path}.inclusionFee`, MAX_TX_FEE),
    totalFee: stroops(t.totalFee, `${path}.totalFee`, MAX_TX_FEE),
  };
  if (BigInt(tx.inclusionFee) === 0n) fail(`${path}.inclusionFee`, "must be at least 1 stroop");
  if (tx.index !== i + 1) fail(`${path}.index`, `must be ${i + 1}`);
  if (tx.entries !== keys.length) fail(`${path}.entries`, "does not match the number of keys");
  if (BigInt(tx.resourceFee) + BigInt(tx.inclusionFee) !== BigInt(tx.totalFee)) {
    fail(`${path}.totalFee`, "is not the resource fee plus the inclusion fee");
  }
  return tx;
}

export function validatePlan(json: unknown): Plan {
  const p = obj(json, "root");
  if (p.version !== 1) fail("version", "must be 1");
  if (p.tool !== "ttl-radar") fail("tool", 'must be "ttl-radar"');
  const network = oneOf(p.network, ["mainnet", "testnet"] as const, "network");
  const networkPassphrase = str(p.networkPassphrase, "networkPassphrase");
  if (networkPassphrase !== PASSPHRASES[network]) fail("networkPassphrase", `does not match ${network}`);
  const contractId = str(p.contractId, "contractId");
  if (!StrKey.isValidContract(contractId)) fail("contractId", "is not a contract ID");
  const createdAt = str(p.createdAt, "createdAt");
  // Strict format: this text is printed before the user agrees to sign.
  if (!ISO_DATE.test(createdAt) || new Date(createdAt).toISOString() !== createdAt) {
    fail("createdAt", "is not a date in the form 2026-10-29T15:00:00.000Z");
  }

  const l = obj(p.limits, "limits");
  const limits = {} as NetworkLimits;
  for (const f of LIMIT_FIELDS) limits[f] = int(l[f], `limits.${f}`, 1);
  const maxEntries = Math.min(limits.txMaxDiskReadEntries, limits.txMaxWriteLedgerEntries, limits.txMaxFootprintEntries);

  // One counter for every key list, so a key sits in one place only and the
  // cap covers the whole plan.
  const counter: KeyCounter = { seen: new Set(), total: 0 };
  const skippedRaw = obj(p.skipped, "skipped");
  const skipped = {
    live: keyList(skippedRaw.live, "skipped.live", contractId, counter),
    missing: keyList(skippedRaw.missing, "skipped.missing", contractId, counter),
  };
  const skippedCount = counter.seen.size;
  if (!Array.isArray(p.transactions)) fail("transactions", "must be an array");
  const transactions = p.transactions.map((t, i) => transaction(t, i, contractId, counter));
  const codeKeys = transactions.flatMap((t) => t.keys).filter((k) => xdr.LedgerKey.fromXDR(k, "base64").switch().name === "contractCode");
  // A contract runs exactly one code entry.
  if (codeKeys.length > 1) fail("transactions", "hold more than one contract code key");

  const s = obj(p.summary, "summary");
  const summary: Plan["summary"] = {
    keysChecked: int(s.keysChecked, "summary.keysChecked"),
    archived: int(s.archived, "summary.archived"),
    live: int(s.live, "summary.live"),
    missing: int(s.missing, "summary.missing"),
    transactions: int(s.transactions, "summary.transactions"),
    lowerBound: int(s.lowerBound, "summary.lowerBound"),
    provenMinimal: typeof s.provenMinimal === "boolean" ? s.provenMinimal : fail("summary.provenMinimal", "must be true or false"),
    bindingLimit: oneOf(s.bindingLimit, BINDING, "summary.bindingLimit"),
    totalFee: stroops(s.totalFee, "summary.totalFee"),
  };
  if (transactions.some((t) => t.entries > maxEntries)) fail("transactions", "hold a transaction with more entries than the limits allow");
  if (summary.transactions !== transactions.length) fail("summary.transactions", "does not match the transaction list");
  if (summary.archived !== counter.seen.size - skippedCount) fail("summary.archived", "does not match the keys in the transactions");
  if (summary.live !== skipped.live.length) fail("summary.live", "does not match skipped.live");
  if (summary.missing !== skipped.missing.length) fail("summary.missing", "does not match skipped.missing");
  if (summary.keysChecked !== counter.seen.size) fail("summary.keysChecked", "does not match the keys in the plan");
  const total = transactions.reduce((a, t) => a + BigInt(t.totalFee), 0n);
  if (BigInt(summary.totalFee) !== total) fail("summary.totalFee", "is not the sum of the transaction fees");

  return {
    version: 1,
    tool: "ttl-radar",
    network,
    networkPassphrase,
    contractId,
    createdAt,
    latestLedger: int(p.latestLedger, "latestLedger", 1),
    keySource: oneOf(p.keySource, KEY_SOURCES, "keySource"),
    limits,
    summary,
    skipped,
    transactions,
  };
}

export function planToJson(plan: Plan): string {
  return `${JSON.stringify(plan, null, 2)}\n`;
}
