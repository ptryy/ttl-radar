// Types of the scan result. The JSON file of `scan --json` has exactly this shape.
import type { NetworkName } from "./types.js";

/** Average seconds per ledger. A constant, so TTL in days is an estimate. */
export const LEDGER_SECONDS = 5;

export const SCAN_SCHEMA_ID = "ttl-radar/scan";
export const SCAN_SCHEMA_VERSION = 1;

export const SCAN_KINDS = ["instance", "code", "data", "balance"] as const;
export type ScanKind = (typeof SCAN_KINDS)[number];

export const SCAN_DURABILITIES = ["persistent", "temporary"] as const;
export type ScanDurability = (typeof SCAN_DURABILITIES)[number];

export const SCAN_STATES = ["live", "archived", "expired", "missing", "ttl-unknown"] as const;
export type ScanState = (typeof SCAN_STATES)[number];

export const KEY_SOURCES = ["key-file", "indexer", "stellar-expert", "contract-only"] as const;
export type KeySource = (typeof KEY_SOURCES)[number];

export interface ScanEntry {
  kind: ScanKind;
  durability: ScanDurability;
  state: ScanState;
  /** TTL as the RPC reported it. Null when the entry is missing. 0 when the RPC reported 0. */
  liveUntilLedgerSeq: number | null;
  /** liveUntilLedgerSeq minus the latest ledger. 0 or negative when not live. Null when unknown. */
  ttlLedgers: number | null;
  /** ttlLedgers times ledgerSeconds, in days, one decimal. Null when ttlLedgers is null. */
  ttlDays: number | null;
  /** Ledger key, XDR base64. */
  key: string;
  /** The contract that owns the entry. For a code entry, the scanned contract that uses the code. */
  contract: string;
  note?: string;
}

export interface ScanSummary {
  entries: number;
  live: number;
  archived: number;
  expired: number;
  missing: number;
  ttlUnknown: number;
}

export interface ScanResult {
  schema: typeof SCAN_SCHEMA_ID;
  version: typeof SCAN_SCHEMA_VERSION;
  network: NetworkName;
  contractId: string;
  latestLedger: number;
  scannedAt: string;
  ledgerSeconds: typeof LEDGER_SECONDS;
  keySources: KeySource[];
  summary: ScanSummary;
  entries: ScanEntry[];
}
