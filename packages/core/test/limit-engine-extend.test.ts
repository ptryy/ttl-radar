import { describe, expect, it } from "vitest";
import { EntryTooLargeError, extendLowerBound, packExtend, packRestore } from "../src/limit-engine.js";
import type { NetworkLimits, PackItem, PackOptions, PackResult } from "../src/types.js";

// Synthetic limits shaped like the public network.
const BASE: NetworkLimits = {
  txMaxDiskReadEntries: 200,
  txMaxDiskReadBytes: 200000,
  txMaxWriteLedgerEntries: 200,
  txMaxWriteBytes: 132096,
  txMaxFootprintEntries: 400,
  txMaxSizeBytes: 132096,
  contractDataEntrySizeBytes: 65536,
  ledgerSeq: 1,
};
const limitsWith = (over: Partial<NetworkLimits>): NetworkLimits => ({ ...BASE, ...over });

const pad = (n: number) => String(n).padStart(4, "0");
const items = (count: number, entryBytes: number, keyBytes = 76, prefix = "k"): PackItem[] =>
  Array.from({ length: count }, (_, i) => ({ key: `${prefix}${pad(i)}`, entryBytes, keyBytes }));

function expectFits(result: PackResult, limits: NetworkLimits, input: PackItem[], options: PackOptions = {}) {
  const margin = options.marginRatio ?? 0;
  const overhead = options.txOverheadBytes ?? 1024;
  for (const batch of result.batches) {
    const keys = batch.items.reduce((s, i) => s + i.keyBytes, 0);
    expect(batch.items.length).toBeGreaterThan(0);
    expect(batch.items.length).toBeLessThanOrEqual(limits.txMaxFootprintEntries);
    expect(batch.keyBytes).toBe(keys);
    expect(keys + overhead).toBeLessThanOrEqual(limits.txMaxSizeBytes * (1 - margin));
  }
  const packed = result.batches.flatMap((b) => b.items.map((i) => i.key)).sort();
  expect(packed).toEqual(input.map((i) => i.key).sort());
  expect(result.provenMinimal).toBe(result.batches.length === result.lowerBound);
}

describe("limit engine, extend mode", () => {
  it("EX-01 600 small items need 2 batches of at most 400 entries, and 2 is proven minimal", () => {
    const input = items(600, 300);
    const result = packExtend(input, BASE);
    expect(result.batches).toHaveLength(2);
    expect(result.batches.every((b) => b.items.length <= 400)).toBe(true);
    expect(result).toMatchObject({ lowerBound: 2, provenMinimal: true, bindingLimit: "footprintEntries" });
    expectFits(result, BASE, input);
  });

  it("EX-01b the footprint limit is the line between one and two batches: 400 items fit, 401 do not", () => {
    const at = packExtend(items(400, 300), BASE);
    expect(at.batches).toHaveLength(1);
    expect(at).toMatchObject({ lowerBound: 1, provenMinimal: true });
    const over = packExtend(items(401, 300), BASE);
    expect(over.batches.map((b) => b.items.length).sort((a, b) => b - a)).toEqual([400, 1]);
    expect(over).toMatchObject({ lowerBound: 2, provenMinimal: true, bindingLimit: "footprintEntries" });
  });

  it("EX-02 live entries are not limited by the disk read or write limits", () => {
    const input = items(400, 5000);
    // 400 entries of 5000 bytes would break every restore limit and still fit in one extension.
    const tight = limitsWith({ txMaxDiskReadEntries: 10, txMaxDiskReadBytes: 1000, txMaxWriteLedgerEntries: 10, txMaxWriteBytes: 1000 });
    const result = packExtend(input, tight);
    expect(result.batches).toHaveLength(1);
    expect(result).toMatchObject({ lowerBound: 1, provenMinimal: true });
    expect(packRestore(input, BASE).batches.length).toBeGreaterThan(1);
  });

  it("EX-03 the footprint limit of the network sets the entry capacity", () => {
    const limits = limitsWith({ txMaxFootprintEntries: 100 });
    const input = items(250, 100);
    const result = packExtend(input, limits);
    expect(result.batches.map((b) => b.items.length)).toEqual([100, 100, 50]);
    expect(result).toMatchObject({ lowerBound: 3, bindingLimit: "footprintEntries", provenMinimal: true });
    expect(extendLowerBound(input, limits)).toEqual({ lowerBound: 3, bindingLimit: "footprintEntries" });
  });

  it("EX-04 large keys make the transaction size bind", () => {
    const limits = limitsWith({ txMaxSizeBytes: 20000 });
    const input = items(100, 200, 1000);
    const result = packExtend(input, limits);
    expect(result.bindingLimit).toBe("txSize");
    expect(result.lowerBound).toBe(Math.ceil(100000 / (20000 - 1024)));
    expect(result.provenMinimal).toBe(true);
    expectFits(result, limits, input);

    const options = { txOverheadBytes: 5000, marginRatio: 0.1 };
    expectFits(packExtend(input, limits, options), limits, input, options);
  });

  it("EX-05 the input order does not change the result", () => {
    const input = [...items(300, 100, 76, "a"), ...items(200, 100, 300, "b"), ...items(100, 100, 40, "c")];
    const first = packExtend(input, BASE);
    expect(packExtend([...input].reverse(), BASE)).toEqual(first);
    expect(packExtend([...input.slice(250), ...input.slice(0, 250)], BASE)).toEqual(first);
  });

  it("EX-06 a key larger than one transaction names the key and the limit", () => {
    const longKey = { key: "long-key", entryBytes: 100, keyBytes: 140000 };
    expect(() => packExtend([longKey], BASE)).toThrow(EntryTooLargeError);
    expect(() => packExtend([longKey], BASE)).toThrow(expect.objectContaining({ key: "long-key", limit: "txSize" }));
  });

  it("EX-07 an empty list needs no transaction", () => {
    expect(packExtend([], BASE)).toMatchObject({ batches: [], lowerBound: 0, provenMinimal: true });
  });

  it("EX-08 bad input is rejected", () => {
    expect(() => packExtend(items(3, 100), limitsWith({ txMaxFootprintEntries: 0 }))).toThrow(/txMaxFootprintEntries/);
    expect(() => packExtend(items(3, 100), limitsWith({ txMaxSizeBytes: Number.NaN }))).toThrow(/txMaxSizeBytes/);
    expect(() => packExtend(items(3, 100), BASE, { marginRatio: 0.9 })).toThrow(RangeError);
    expect(() => packExtend(items(3, 100), BASE, { txOverheadBytes: -1 })).toThrow(RangeError);
    expect(() => packExtend(items(3, 100), limitsWith({ txMaxSizeBytes: 1000 }))).toThrow(/txSize capacity/);
    expect(() => packExtend([{ key: "", entryBytes: 1, keyBytes: 1 }], BASE)).toThrow(TypeError);
    expect(() => packExtend([{ key: "a", entryBytes: 0, keyBytes: 1 }], BASE)).toThrow(RangeError);
    expect(() => packExtend([...items(1, 100), ...items(1, 100)], BASE)).toThrow(/more than once/);
    expect(() => extendLowerBound("nope" as unknown as PackItem[], BASE)).toThrow(TypeError);
  });

  it("EX-09 limits that only restore uses are not checked for extend", () => {
    const limits = limitsWith({ txMaxDiskReadBytes: 0 });
    expect(() => packExtend(items(3, 100), limits)).not.toThrow();
    expect(() => packRestore(items(3, 100), limits)).toThrow(/txMaxDiskReadBytes/);
  });
});
