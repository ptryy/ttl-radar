// Splits restore or extend items into few transactions that fit every per-transaction limit of the mode. First fit
// decreasing gives the split. For small lists, a bounded search tries to remove any batch above the
// lower bound. The result says whether its count is proven to be the fewest. Pure: no network,
// no clock, same input gives the same output.
import { capacityOf, isPositiveInt, type Capacity, type PackMode } from "./limit-capacity.js";
import type { Batch, BindingLimit, NetworkLimits, PackItem, PackOptions, PackResult } from "./types.js";

// The search only runs on short lists, where a few large entries can leave first fit one batch high.
const SEARCH_MAX_ITEMS = 40;
const SEARCH_NODE_BUDGET = 150_000;

/**
 * Bytes a full ledger entry adds to the entry data the RPC returns: the last modified ledger
 * sequence and the extension. Add them to the size of the returned data to get `PackItem.entryBytes`.
 */
export const LEDGER_ENTRY_ENVELOPE_BYTES = 8;

/** Size of a full ledger entry from the size of the entry data the RPC returns. */
export function fullEntryBytes(entryDataBytes: number): number {
  return entryDataBytes + LEDGER_ENTRY_ENVELOPE_BYTES;
}

/** Thrown when one item alone does not fit in a transaction, so no split can restore it. */
export class EntryTooLargeError extends Error {
  readonly key: string;
  readonly limit: BindingLimit;
  readonly size: number;
  readonly capacity: number;

  constructor(key: string, limit: BindingLimit, size: number, capacity: number) {
    super(`entry ${key} needs ${size} bytes, over the ${limit} capacity of ${capacity} bytes per transaction`);
    this.name = "EntryTooLargeError";
    this.key = key;
    this.limit = limit;
    this.size = size;
    this.capacity = capacity;
  }
}

function validateItems(items: readonly PackItem[]): void {
  if (!Array.isArray(items)) throw new TypeError("items must be an array");
  const seen = new Set<string>();
  for (const item of items) {
    if (typeof item?.key !== "string" || item.key.length === 0) {
      throw new TypeError("every item needs a non-empty key string");
    }
    if (!isPositiveInt(item.entryBytes) || !isPositiveInt(item.keyBytes)) {
      throw new RangeError(`item ${item.key} needs positive integer entryBytes and keyBytes`);
    }
    if (seen.has(item.key)) throw new RangeError(`item ${item.key} appears more than once`);
    seen.add(item.key);
  }
}

function lowerBoundOf(items: readonly PackItem[], cap: Capacity): { lowerBound: number; bindingLimit: BindingLimit } {
  let entryBytes = 0;
  let keyBytes = 0;
  for (const item of items) {
    entryBytes += item.entryBytes;
    keyBytes += item.keyBytes;
  }
  // Order sets the tie break: the first dimension reaching the maximum is reported.
  const bounds: [BindingLimit, number][] = [
    [cap.entriesLimit, Math.ceil(items.length / cap.entries)],
    ["writeBytes", Math.ceil(entryBytes / cap.writeBytes)],
    ["readBytes", Math.ceil(entryBytes / cap.readBytes)],
    ["txSize", Math.ceil(keyBytes / cap.txSize)],
  ];
  let best: [BindingLimit, number] = [cap.entriesLimit, 0];
  for (const bound of bounds) if (bound[1] > best[1]) best = bound;
  return { lowerBound: best[1], bindingLimit: best[0] };
}

function lowerBoundFor(mode: PackMode, items: readonly PackItem[], limits: NetworkLimits, options?: PackOptions) {
  capacityOf(mode, limits, options);
  validateItems(items);
  return lowerBoundOf(items, capacityOf(mode, limits, options, true));
}

/** Fewest transactions any restore split could use, from the totals and the limits. */
export function restoreLowerBound(
  items: readonly PackItem[],
  limits: NetworkLimits,
  options?: PackOptions,
): { lowerBound: number; bindingLimit: BindingLimit } {
  return lowerBoundFor("restore", items, limits, options);
}

/** Fewest transactions any extend split could use, from the totals and the limits. */
export function extendLowerBound(
  items: readonly PackItem[],
  limits: NetworkLimits,
  options?: PackOptions,
): { lowerBound: number; bindingLimit: BindingLimit } {
  return lowerBoundFor("extend", items, limits, options);
}

/** Largest share of any per-transaction capacity this item takes. */
function shareOf(item: PackItem, cap: Capacity): number {
  return Math.max(
    1 / cap.entries,
    item.entryBytes / cap.writeBytes,
    item.entryBytes / cap.readBytes,
    item.keyBytes / cap.txSize,
  );
}

function checkFitsAlone(item: PackItem, cap: Capacity): void {
  if (item.entryBytes > cap.writeBytes) {
    throw new EntryTooLargeError(item.key, "writeBytes", item.entryBytes, cap.writeBytes);
  }
  if (item.entryBytes > cap.readBytes) {
    throw new EntryTooLargeError(item.key, "readBytes", item.entryBytes, cap.readBytes);
  }
  if (item.keyBytes > cap.txSize) throw new EntryTooLargeError(item.key, "txSize", item.keyBytes, cap.txSize);
}

function fits(batch: Batch, item: PackItem, cap: Capacity): boolean {
  return (
    batch.items.length < cap.entries &&
    batch.writeBytes + item.entryBytes <= cap.writeBytes &&
    batch.readBytes + item.entryBytes <= cap.readBytes &&
    batch.keyBytes + item.keyBytes <= cap.txSize
  );
}

/** Depth first search for a split into at most `maxBatches` batches, within a node budget. */
function searchSplit(sorted: readonly PackItem[], cap: Capacity, maxBatches: number): Batch[] | null {
  const batches: Batch[] = [];
  let nodes = 0;
  const place = (index: number): boolean => {
    if (index === sorted.length) return true;
    if (++nodes > SEARCH_NODE_BUDGET) return false;
    const item = sorted[index]!;
    const tried = new Set<string>();
    for (const batch of batches) {
      // Batches in the same state lead to the same result, so one is enough.
      const state = `${batch.items.length}:${batch.writeBytes}:${batch.keyBytes}`;
      if (tried.has(state) || !fits(batch, item, cap)) continue;
      tried.add(state);
      batch.items.push(item);
      batch.writeBytes += item.entryBytes;
      batch.readBytes += item.entryBytes;
      batch.keyBytes += item.keyBytes;
      if (place(index + 1)) return true;
      batch.items.pop();
      batch.writeBytes -= item.entryBytes;
      batch.readBytes -= item.entryBytes;
      batch.keyBytes -= item.keyBytes;
    }
    if (batches.length < maxBatches) {
      batches.push({
        items: [item],
        writeBytes: item.entryBytes,
        readBytes: item.entryBytes,
        keyBytes: item.keyBytes,
      });
      if (place(index + 1)) return true;
      batches.pop();
    }
    return false;
  };
  return place(0) ? batches : null;
}

/** First fit decreasing by the largest share of any limit, a bounded search on short lists, then a check against the lower bound. */
function pack(mode: PackMode, items: readonly PackItem[], limits: NetworkLimits, options?: PackOptions): PackResult {
  const cap = capacityOf(mode, limits, options);
  const raw = capacityOf(mode, limits, options, true);
  validateItems(items);
  for (const item of items) checkFitsAlone(item, raw);

  // Key order breaks ties so the result does not depend on the input order.
  const sorted = items
    .map((item) => ({ item, share: shareOf(item, cap) }))
    .sort((a, b) => b.share - a.share || (a.item.key < b.item.key ? -1 : a.item.key > b.item.key ? 1 : 0))
    .map(({ item }) => item);

  let batches: Batch[] = [];
  for (const item of sorted) {
    let target = batches.find((batch) => batch.items.length > 0 && fits(batch, item, cap));
    if (!target) {
      // An item that opens a batch only has to fit the raw limits, even past the margin.
      target = { items: [], writeBytes: 0, readBytes: 0, keyBytes: 0 };
      batches.push(target);
    }
    target.items.push(item);
    target.writeBytes += item.entryBytes;
    target.readBytes += item.entryBytes;
    target.keyBytes += item.keyBytes;
  }

  const { lowerBound, bindingLimit } = lowerBoundOf(items, raw);
  if (items.length <= SEARCH_MAX_ITEMS) {
    // Try one batch fewer until the lower bound is reached or a count cannot be found.
    for (let count = batches.length - 1; count >= Math.max(lowerBound, 1); count--) {
      const better = searchSplit(sorted, cap, count);
      if (!better) break;
      batches = better;
    }
  }
  return { batches, lowerBound, provenMinimal: batches.length === lowerBound, bindingLimit };
}

/** Packs archived entries for restore. Entries are read from disk and written back, so every entry and byte limit applies. */
export function packRestore(items: readonly PackItem[], limits: NetworkLimits, options?: PackOptions): PackResult {
  return pack("restore", items, limits, options);
}

/** Packs live entries for TTL extension. Only the footprint entry count and the transaction size bind. */
export function packExtend(items: readonly PackItem[], limits: NetworkLimits, options?: PackOptions): PackResult {
  return pack("extend", items, limits, options);
}
