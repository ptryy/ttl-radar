// Reads the live, archived or missing state of ledger entries from the RPC. Never from an explorer.
import { xdr } from "@stellar/stellar-sdk";
import { fullEntryBytes } from "./limit-engine.js";
import { dedupeKeys, instanceKey, keyToBase64 } from "./ledger-keys.js";
import type { EntryState, EntryStates, RpcLike } from "./types.js";

/** Keys sent in one getLedgerEntries call, well under the default cap of public RPC nodes. */
export const RPC_KEYS_PER_REQUEST = 100;

type StateRpc = Pick<RpcLike, "getLedgerEntries" | "getLatestLedger">;

/** Thrown when the RPC answer holds a key that was not asked for, or holds a key twice. */
export class UnexpectedRpcEntryError extends Error {
  constructor(
    readonly key: string,
    reason: string,
  ) {
    super(`RPC response rejected: ${reason} (key ${key})`);
    this.name = "UnexpectedRpcEntryError";
  }
}

interface ReturnedEntry {
  data: xdr.LedgerEntryData;
  liveUntilLedgerSeq: number;
  entryBytes: number;
}

interface RawStates {
  latestLedger: number;
  keys: { b64: string; keyBytes: number }[];
  found: Map<string, ReturnedEntry>;
}

function assertLedgerSeq(value: unknown, what: string): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    throw new Error(`RPC response rejected: ${what} is not a ledger number (${String(value)})`);
  }
  return value;
}

/** Rebuilds the ledger key a contract entry body belongs to. Other entry types have no key here. */
function keyOfBody(data: xdr.LedgerEntryData): xdr.LedgerKey | undefined {
  switch (data.switch().value) {
    case xdr.LedgerEntryType.contractData().value: {
      const body = data.contractData();
      return xdr.LedgerKey.contractData(
        new xdr.LedgerKeyContractData({ contract: body.contract(), key: body.key(), durability: body.durability() }),
      );
    }
    case xdr.LedgerEntryType.contractCode().value:
      return xdr.LedgerKey.contractCode(new xdr.LedgerKeyContractCode({ hash: data.contractCode().hash() }));
    default:
      return undefined;
  }
}

async function readRaw(rpc: StateRpc, keys: readonly xdr.LedgerKey[]): Promise<RawStates> {
  const unique = dedupeKeys(keys);
  const raw: RawStates = {
    latestLedger: 0,
    keys: unique.map((k) => ({ b64: keyToBase64(k), keyBytes: k.toXDR().length })),
    found: new Map(),
  };
  if (unique.length === 0) {
    const latest = await rpc.getLatestLedger();
    raw.latestLedger = assertLedgerSeq(latest.sequence, "latest ledger");
    return raw;
  }
  for (let start = 0; start < unique.length; start += RPC_KEYS_PER_REQUEST) {
    const page = unique.slice(start, start + RPC_KEYS_PER_REQUEST);
    const asked = new Map(page.map((k) => [keyToBase64(k), k]));
    const res = await rpc.getLedgerEntries(...page);
    raw.latestLedger = Math.max(raw.latestLedger, assertLedgerSeq(res.latestLedger, "latestLedger"));
    for (const entry of res.entries ?? []) {
      const b64 = keyToBase64(entry.key);
      const key = asked.get(b64);
      if (!key) throw new UnexpectedRpcEntryError(b64, "the key was not requested");
      if (raw.found.has(b64)) throw new UnexpectedRpcEntryError(b64, "the key is returned twice");
      // Decode again with this module's XDR types, so a client built on another copy of the SDK
      // (CJS next to ESM) cannot hand over objects that fail instanceof and enum identity checks.
      const data = xdr.LedgerEntryData.fromXDR(entry.val.toXDR());
      if (data.switch().value !== key.switch().value) {
        throw new UnexpectedRpcEntryError(b64, `entry type ${data.switch().name} does not match the key`);
      }
      // A reply can put any body of the right type under a requested key. Rebuild the key from the
      // body and compare, so a swapped instance or data entry is rejected.
      const bodyKey = keyOfBody(data);
      if (!bodyKey || keyToBase64(bodyKey) !== b64) {
        throw new UnexpectedRpcEntryError(b64, "the entry body does not belong to the requested key");
      }
      raw.found.set(b64, {
        data,
        liveUntilLedgerSeq: assertLedgerSeq(entry.liveUntilLedgerSeq, "liveUntilLedgerSeq"),
        entryBytes: fullEntryBytes(data.toXDR().length),
      });
    }
  }
  return raw;
}

function toState(b64: string, keyBytes: number, found: ReturnedEntry | undefined, latest: number): EntryState {
  if (!found) return { key: b64, status: "missing", keyBytes };
  return {
    key: b64,
    status: found.liveUntilLedgerSeq < latest ? "archived" : "live",
    liveUntilLedgerSeq: found.liveUntilLedgerSeq,
    entryBytes: found.entryBytes,
    keyBytes,
  };
}

/**
 * Reads the state of every key, in pages of RPC_KEYS_PER_REQUEST. Duplicate keys are read once.
 * The status of every key is judged against the highest latestLedger seen across pages.
 * Since protocol 23 the RPC returns an archived persistent entry with liveUntilLedgerSeq 0,
 * so "archived" means the entry came back with a TTL below the latest ledger, and "missing"
 * means the RPC returned nothing for the key.
 */
export async function readEntryStates(rpc: StateRpc, keys: readonly xdr.LedgerKey[]): Promise<EntryStates> {
  const raw = await readRaw(rpc, keys);
  return {
    latestLedger: raw.latestLedger,
    states: raw.keys.map(({ b64, keyBytes }) => toState(b64, keyBytes, raw.found.get(b64), raw.latestLedger)),
  };
}

export interface InstanceRead {
  key: xdr.LedgerKey;
  state: EntryState;
  /** The instance entry. Present for live and archived instances, so the code key can be derived. */
  data?: xdr.LedgerEntryData;
}

/** Reads the instance entry of a contract. */
export async function readInstance(rpc: StateRpc, contractId: string): Promise<InstanceRead> {
  const key = instanceKey(contractId);
  const raw = await readRaw(rpc, [key]);
  const [only] = raw.keys;
  if (!only) throw new Error("instance key was not read");
  const found = raw.found.get(only.b64);
  return {
    key,
    state: toState(only.b64, only.keyBytes, found, raw.latestLedger),
    ...(found ? { data: found.data } : {}),
  };
}
