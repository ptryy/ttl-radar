// Shared types for the core package. Every module codes against these.
import type { rpc } from "@stellar/stellar-sdk";

export type NetworkName = "mainnet" | "testnet";

/** Per-transaction limits read from the network config settings at run time. */
export interface NetworkLimits {
  /** Entries one transaction can read from disk (archived entries count here). */
  txMaxDiskReadEntries: number;
  /** Bytes one transaction can read from disk. */
  txMaxDiskReadBytes: number;
  /** Entries one transaction can write. */
  txMaxWriteLedgerEntries: number;
  /** Bytes one transaction can write. */
  txMaxWriteBytes: number;
  /** Entries in one transaction's footprint (read only plus read write). */
  txMaxFootprintEntries: number;
  /** Size of one transaction envelope in bytes. */
  txMaxSizeBytes: number;
  /** Largest contract data entry in bytes. */
  contractDataEntrySizeBytes: number;
  /** Ledger sequence at which the limits were read. */
  ledgerSeq: number;
}

/** One ledger entry to restore, as the limit engine sees it. */
export interface PackItem {
  /** Ledger key, XDR base64. Unique within one pack call. */
  key: string;
  /** Size in bytes of the full ledger entry XDR. Counts toward read and write bytes. */
  entryBytes: number;
  /** Size in bytes of the ledger key XDR. Counts toward the transaction size. */
  keyBytes: number;
}

export interface PackOptions {
  /** Share of each byte limit kept free as a margin, from 0 to 0.5. Default 0, because entry sizes are exact and the simulation step re-checks resources. */
  marginRatio?: number;
  /** Envelope bytes that do not come from footprint keys. Default 1024. */
  txOverheadBytes?: number;
}

/** The limit that sets a lower bound. `entries` is the restore entry limit, `footprintEntries` the extend one. */
export type BindingLimit = "entries" | "footprintEntries" | "writeBytes" | "readBytes" | "txSize";

export interface Batch {
  items: PackItem[];
  writeBytes: number;
  readBytes: number;
  keyBytes: number;
}

export interface PackResult {
  batches: Batch[];
  /** Fewest transactions any split could use, from the totals and the limits. */
  lowerBound: number;
  /** True when batches.length equals lowerBound, so the split is proven to be the fewest. */
  provenMinimal: boolean;
  /** The limit that sets the lower bound. */
  bindingLimit: BindingLimit;
}

export type EntryStatus = "live" | "archived" | "missing";

export interface EntryState {
  key: string;
  status: EntryStatus;
  liveUntilLedgerSeq?: number;
  /** Size of the full LedgerEntry XDR (entry data plus 8 bytes), as the limit engine counts it. */
  entryBytes?: number;
  keyBytes: number;
}

export interface EntryStates {
  latestLedger: number;
  states: EntryState[];
}

/** The subset of the RPC client the core uses. Tests pass a fake. */
export type RpcLike = Pick<
  rpc.Server,
  | "getNetwork"
  | "getLatestLedger"
  | "getLedgerEntries"
  | "simulateTransaction"
  | "getAccount"
  | "sendTransaction"
  | "getTransaction"
>;

/** Fee numbers are in stroops, kept as decimal strings in JSON. */
export interface PlanTransaction {
  index: number;
  keys: string[];
  entries: number;
  writeBytes: number;
  readBytes: number;
  resourceFee: string;
  inclusionFee: string;
  totalFee: string;
}

export interface Plan {
  version: 1;
  tool: "ttl-radar";
  network: NetworkName;
  networkPassphrase: string;
  contractId: string;
  createdAt: string;
  latestLedger: number;
  keySource: "key-file" | "stellar-expert" | "contract-only";
  limits: NetworkLimits;
  summary: {
    keysChecked: number;
    archived: number;
    live: number;
    missing: number;
    transactions: number;
    lowerBound: number;
    provenMinimal: boolean;
    bindingLimit: BindingLimit;
    totalFee: string;
  };
  skipped: { live: string[]; missing: string[] };
  transactions: PlanTransaction[];
}

export interface Logger {
  info(message: string): void;
  warn(message: string): void;
}
