// A scan file is untrusted input: another command reads it, and the user may have edited it.
// validateScan checks every field and returns a fresh object that holds only the known fields.
import { StrKey } from "@stellar/stellar-sdk";
import { keyFromBase64 } from "./ledger-keys.js";
import {
  KEY_SOURCES,
  LEDGER_SECONDS,
  SCAN_DURABILITIES,
  SCAN_KINDS,
  SCAN_SCHEMA_ID,
  SCAN_SCHEMA_VERSION,
  SCAN_STATES,
  type ScanEntry,
  type ScanResult,
  type ScanSummary,
} from "./scan-types.js";
import type { NetworkName } from "./types.js";

export class ScanValidationError extends Error {
  override name = "ScanValidationError";
}

const MAX_ENTRIES = 100_002;
const MAX_NOTE_LENGTH = 256;
const MAX_KEY_LENGTH = 2048;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const NETWORKS_ALLOWED: readonly NetworkName[] = ["mainnet", "testnet"];

function fail(path: string, why: string): never {
  throw new ScanValidationError(`scan ${path}: ${why}`);
}

function obj(v: unknown, path: string): Record<string, unknown> {
  if (typeof v !== "object" || v === null || Array.isArray(v)) fail(path, "must be an object");
  return v as Record<string, unknown>;
}

function int(v: unknown, path: string, min = 0): number {
  if (typeof v !== "number" || !Number.isSafeInteger(v) || v < min) fail(path, `must be a whole number >= ${min}`);
  return v;
}

function oneOf<T extends string>(v: unknown, allowed: readonly T[], path: string): T {
  if (typeof v !== "string" || !allowed.includes(v as T)) fail(path, `must be one of ${allowed.join(", ")}`);
  return v as T;
}

function contractId(v: unknown, path: string): string {
  if (typeof v !== "string" || !StrKey.isValidContract(v)) fail(path, "must be a contract ID (C...)");
  return v;
}

function nullableInt(v: unknown, path: string, allowNegative: boolean): number | null {
  if (v === null) return null;
  if (typeof v !== "number" || !Number.isSafeInteger(v) || (!allowNegative && v < 0)) {
    fail(path, allowNegative ? "must be a whole number or null" : "must be a whole number >= 0 or null");
  }
  return v;
}

function entry(v: unknown, path: string): ScanEntry {
  const e = obj(v, path);
  const key = e.key;
  if (typeof key !== "string" || key.length > MAX_KEY_LENGTH) fail(`${path}.key`, "must be a ledger key in XDR base64");
  try {
    keyFromBase64(key);
  } catch {
    fail(`${path}.key`, "is not a valid ledger key");
  }
  const ttlDays = e.ttlDays;
  if (ttlDays !== null && (typeof ttlDays !== "number" || !Number.isFinite(ttlDays))) {
    fail(`${path}.ttlDays`, "must be a number or null");
  }
  const out: ScanEntry = {
    kind: oneOf(e.kind, SCAN_KINDS, `${path}.kind`),
    durability: oneOf(e.durability, SCAN_DURABILITIES, `${path}.durability`),
    state: oneOf(e.state, SCAN_STATES, `${path}.state`),
    liveUntilLedgerSeq: nullableInt(e.liveUntilLedgerSeq, `${path}.liveUntilLedgerSeq`, false),
    ttlLedgers: nullableInt(e.ttlLedgers, `${path}.ttlLedgers`, true),
    ttlDays: ttlDays as number | null,
    key,
    contract: contractId(e.contract, `${path}.contract`),
  };
  if (e.note !== undefined) {
    if (typeof e.note !== "string" || e.note.length > MAX_NOTE_LENGTH) fail(`${path}.note`, "must be a short string");
    out.note = e.note;
  }
  if ((out.ttlLedgers === null) !== (out.ttlDays === null)) fail(path, "ttlLedgers and ttlDays must both be set or both be null");
  if (out.state === "missing" && out.liveUntilLedgerSeq !== null) fail(path, "a missing entry has no liveUntilLedgerSeq");
  if (out.state === "expired" && out.durability !== "temporary") fail(path, "only a temporary entry can be expired");
  if (out.state === "archived" && out.durability !== "persistent") fail(path, "only a persistent entry can be archived");
  return out;
}

function summary(v: unknown, entries: readonly ScanEntry[]): ScanSummary {
  const s = obj(v, "summary");
  const count = (state: string): number => entries.filter((e) => e.state === state).length;
  const expected: ScanSummary = {
    entries: entries.length,
    live: count("live"),
    archived: count("archived"),
    expired: count("expired"),
    missing: count("missing"),
    ttlUnknown: count("ttl-unknown"),
  };
  for (const field of Object.keys(expected) as Array<keyof ScanSummary>) {
    if (int(s[field], `summary.${field}`) !== expected[field]) fail(`summary.${field}`, "does not match the entries");
  }
  return expected;
}

export function validateScan(json: unknown): ScanResult {
  const s = obj(json, "file");
  if (s.schema !== SCAN_SCHEMA_ID) fail("schema", `must be "${SCAN_SCHEMA_ID}"`);
  if (s.version !== SCAN_SCHEMA_VERSION) fail("version", `must be ${SCAN_SCHEMA_VERSION}`);
  if (s.ledgerSeconds !== LEDGER_SECONDS) fail("ledgerSeconds", `must be ${LEDGER_SECONDS}`);
  if (typeof s.scannedAt !== "string" || !ISO_DATE.test(s.scannedAt) || Number.isNaN(Date.parse(s.scannedAt))) {
    fail("scannedAt", "must be an ISO 8601 UTC time like 2026-01-01T00:00:00.000Z");
  }
  if (!Array.isArray(s.keySources) || s.keySources.length === 0 || s.keySources.length > KEY_SOURCES.length) {
    fail("keySources", "must be a short list of key sources");
  }
  if (!Array.isArray(s.entries) || s.entries.length > MAX_ENTRIES) fail("entries", "must be a list of entries");
  const entries = s.entries.map((e, i) => entry(e, `entries[${i}]`));
  const seen = new Set<string>();
  for (const [i, e] of entries.entries()) {
    if (seen.has(e.key)) fail(`entries[${i}].key`, "is listed twice");
    seen.add(e.key);
  }
  const keySources = s.keySources.map((k, i) => oneOf(k, KEY_SOURCES, `keySources[${i}]`));
  if (new Set(keySources).size !== keySources.length) fail("keySources", "must not repeat a source");
  return {
    schema: SCAN_SCHEMA_ID,
    version: SCAN_SCHEMA_VERSION,
    network: oneOf(s.network, NETWORKS_ALLOWED, "network"),
    contractId: contractId(s.contractId, "contractId"),
    latestLedger: int(s.latestLedger, "latestLedger"),
    scannedAt: s.scannedAt,
    ledgerSeconds: LEDGER_SECONDS,
    keySources,
    summary: summary(s.summary, entries),
    entries,
  };
}
