// Types of the extend plan. The JSON file of `extend --dry-run --json` has exactly this shape.
import type { LEDGER_SECONDS, KeySource } from "./scan-types.js";
import type { BindingLimit, NetworkLimits, NetworkName } from "./types.js";

export const EXTEND_SCHEMA_ID = "ttl-radar/extend-plan";
export const EXTEND_SCHEMA_VERSION = 1;

export interface ExtendTransaction {
  index: number;
  /** Ledger keys, XDR base64. All go in the read only footprint. */
  keys: string[];
  entries: number;
  /** Fees are whole stroops kept as decimal strings. */
  resourceFee: string;
  inclusionFee: string;
  totalFee: string;
}

/** Keys the plan leaves out, grouped by the reason. Each list holds ledger keys, XDR base64. */
export interface ExtendSkipped {
  /** Live until the near target ledger or later already, so a second run does not pay again. */
  alreadyNearTarget: string[];
  /** Persistent entries past their TTL. Run `restore` first. */
  archived: string[];
  /** Temporary entries past their TTL. They are gone. */
  expired: string[];
  missing: string[];
  /** Token balances live in another contract and are not extended. */
  balances: string[];
  /** TTL 0 that a restore simulation could not tell from archived. */
  unconfirmed: string[];
  /** Kept out by the simulation: the RPC dropped them from the footprint. */
  droppedBySimulation: string[];
}

export interface ExtendPlan {
  schema: typeof EXTEND_SCHEMA_ID;
  version: typeof EXTEND_SCHEMA_VERSION;
  network: NetworkName;
  networkPassphrase: string;
  contractId: string;
  createdAt: string;
  latestLedger: number;
  ledgerSeconds: typeof LEDGER_SECONDS;
  keySources: KeySource[];
  /** Account the simulations used. */
  source: string;
  target: {
    /** The flag as the user wrote it. */
    requested: string;
    /** `extendTo` of every transaction: ledgers from the ledger it runs in. */
    ledgers: number;
    /** latestLedger plus ledgers. A transaction run later lives its entries until at least the ledger it runs in plus `ledgers`. */
    liveUntilLedger: number;
    /** Ledgers an entry may fall short of the target and still count as done. */
    skipWithinLedgers: number;
    /** liveUntilLedger minus skipWithinLedgers. Entries live until this ledger or later count as done. */
    nearTargetLedger: number;
    /** Estimate from ledgerSeconds, ISO 8601. */
    approxDate: string;
    maxEntryTtl: number;
    minPersistentTtl: number;
  };
  limits: NetworkLimits;
  summary: {
    keysChecked: number;
    toExtend: number;
    transactions: number;
    lowerBound: number;
    provenMinimal: boolean;
    bindingLimit: BindingLimit;
    totalFee: string;
  };
  skipped: ExtendSkipped;
  transactions: ExtendTransaction[];
}
