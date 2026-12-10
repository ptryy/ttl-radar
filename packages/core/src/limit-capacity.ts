// Per-transaction room for each packing mode, from the network limits and the caller's options.
import type { BindingLimit, NetworkLimits, PackOptions } from "./types.js";

// Entry sizes are exact and the simulation step re-checks resources, so no byte margin by default.
const DEFAULT_MARGIN_RATIO = 0;
const DEFAULT_TX_OVERHEAD_BYTES = 1024;
const MAX_MARGIN_RATIO = 0.5;

/** Room in one transaction, after the margin and the envelope overhead. */
export interface Capacity {
  /** Most entries in one transaction. */
  entries: number;
  /** Name reported when the entry count sets the lower bound. */
  entriesLimit: BindingLimit;
  writeBytes: number;
  readBytes: number;
  txSize: number;
}

export type PackMode = "restore" | "extend";

// The fields each mode reads. Limits a mode does not use are not checked for it.
const FIELDS: Record<PackMode, readonly (keyof NetworkLimits)[]> = {
  restore: [
    "txMaxDiskReadEntries",
    "txMaxDiskReadBytes",
    "txMaxWriteLedgerEntries",
    "txMaxWriteBytes",
    "txMaxFootprintEntries",
    "txMaxSizeBytes",
  ],
  extend: ["txMaxFootprintEntries", "txMaxSizeBytes"],
};

export function isPositiveInt(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

export function capacityOf(mode: PackMode, limits: NetworkLimits, options: PackOptions = {}, rawLimits = false): Capacity {
  const requested = options.marginRatio ?? DEFAULT_MARGIN_RATIO;
  const overhead = options.txOverheadBytes ?? DEFAULT_TX_OVERHEAD_BYTES;
  if (typeof requested !== "number" || !Number.isFinite(requested) || requested < 0 || requested > MAX_MARGIN_RATIO) {
    throw new RangeError(`marginRatio must be a number from 0 to ${MAX_MARGIN_RATIO}, got ${String(requested)}`);
  }
  // The raw capacity is the network limit less the fixed envelope allowance, so it is cautious on transaction size. The margin only shapes how batches are filled.
  const margin = rawLimits ? 0 : requested;
  if (!Number.isSafeInteger(overhead) || overhead < 0) {
    throw new RangeError(`txOverheadBytes must be a non-negative integer, got ${String(overhead)}`);
  }
  for (const field of FIELDS[mode]) {
    if (!isPositiveInt(limits[field])) {
      throw new RangeError(`limit ${field} must be a positive integer, got ${String(limits[field])}`);
    }
  }
  const txSize = Math.floor(limits.txMaxSizeBytes * (1 - margin)) - overhead;
  const capacity: Capacity =
    mode === "restore"
      ? {
          // A restored entry is read from the archive and written back, so every entry limit applies.
          entries: Math.min(limits.txMaxDiskReadEntries, limits.txMaxWriteLedgerEntries, limits.txMaxFootprintEntries),
          entriesLimit: "entries",
          writeBytes: Math.floor(limits.txMaxWriteBytes * (1 - margin)),
          readBytes: Math.floor(limits.txMaxDiskReadBytes * (1 - margin)),
          txSize,
        }
      : {
          // A live entry stays in memory and an extension rewrites no data, so a testnet probe
          // saw no disk read or write bytes. Only the footprint and the envelope limit it.
          entries: limits.txMaxFootprintEntries,
          entriesLimit: "footprintEntries",
          writeBytes: Infinity,
          readBytes: Infinity,
          txSize,
        };
  for (const [name, value] of Object.entries(capacity)) {
    if (typeof value === "number" && value < 1) {
      throw new RangeError(`the limits and options leave no ${name} capacity in a transaction`);
    }
  }
  return capacity;
}
