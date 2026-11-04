import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { xdr } from "@stellar/stellar-sdk";
import { describe, expect, it } from "vitest";
import { EntryTooLargeError, fullEntryBytes, packRestore, restoreLowerBound } from "../src/limit-engine.js";
import { parseNetworkLimits } from "../src/network-limits.js";
import type { NetworkLimits, PackItem, PackOptions, PackResult } from "../src/types.js";

// Synthetic limits shaped like the public network, so each test can move one limit.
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
const items = (count: number, entryBytes: number, keyBytes = 48, prefix = "k"): PackItem[] =>
  Array.from({ length: count }, (_, i) => ({ key: `${prefix}${pad(i)}`, entryBytes, keyBytes }));

/** Asserts every batch fits the limits with the same margin and overhead the engine used. */
function expectFits(result: PackResult, limits: NetworkLimits, input: PackItem[], options: PackOptions = {}) {
  const margin = options.marginRatio ?? 0;
  const overhead = options.txOverheadBytes ?? 1024;
  const entryCap = Math.min(limits.txMaxDiskReadEntries, limits.txMaxWriteLedgerEntries, limits.txMaxFootprintEntries);
  for (const batch of result.batches) {
    const bytes = batch.items.reduce((s, i) => s + i.entryBytes, 0);
    const keys = batch.items.reduce((s, i) => s + i.keyBytes, 0);
    expect(batch.items.length).toBeGreaterThan(0);
    expect(batch.items.length).toBeLessThanOrEqual(entryCap);
    expect(batch.writeBytes).toBe(bytes);
    expect(batch.readBytes).toBe(bytes);
    expect(batch.keyBytes).toBe(keys);
    expect(bytes).toBeLessThanOrEqual(limits.txMaxWriteBytes * (1 - margin));
    expect(bytes).toBeLessThanOrEqual(limits.txMaxDiskReadBytes * (1 - margin));
    expect(keys + overhead).toBeLessThanOrEqual(limits.txMaxSizeBytes * (1 - margin));
  }
  // Every item lands in exactly one batch.
  const packed = result.batches.flatMap((b) => b.items.map((i) => i.key)).sort();
  expect(packed).toEqual(input.map((i) => i.key).sort());
  expect(result.provenMinimal).toBe(result.batches.length === result.lowerBound);
}

describe("limit engine", () => {
  it("LE-01 0 items give 0 batches and lower bound 0", () => {
    const result = packRestore([], BASE);
    expect(result).toMatchObject({ batches: [], lowerBound: 0, provenMinimal: true });
    expect(restoreLowerBound([], BASE).lowerBound).toBe(0);
  });

  it("LE-02 450 small items need 3 transactions", () => {
    const input = items(450, 120);
    const result = packRestore(input, BASE);
    expect(result.batches.map((b) => b.items.length)).toEqual([200, 200, 50]);
    expect(result).toMatchObject({ lowerBound: 3, provenMinimal: true, bindingLimit: "entries" });
    expectFits(result, BASE, input);
  });

  it("LE-03 packs by bytes when bytes bind before the entry count", () => {
    const input = items(200, 2000);
    const result = packRestore(input, BASE);
    expect(result.bindingLimit).toBe("writeBytes");
    expect(result.batches.length).toBe(4);
    expect(result.provenMinimal).toBe(true);
    expectFits(result, BASE, input);

    const readTight = limitsWith({ txMaxDiskReadBytes: 60000 });
    const byRead = packRestore(input, readTight);
    expect(byRead.bindingLimit).toBe("readBytes");
    expect(byRead.lowerBound).toBe(Math.ceil((200 * 2000) / 60000));
    expectFits(byRead, readTight, input);
  });

  it("LE-04 mixed sizes that break a plain count split still fit every limit", () => {
    const input = [...items(80, 2600, 48, "a"), ...items(370, 160, 48, "b")];
    const entryCap = 200;
    const firstChunkBytes = input.slice(0, entryCap).reduce((s, i) => s + i.entryBytes, 0);
    expect(firstChunkBytes).toBeGreaterThan(BASE.txMaxWriteBytes);

    const result = packRestore(input, BASE);
    expect(result.batches.length).toBeLessThanOrEqual(result.lowerBound + 1);
    expect(result.lowerBound).toBe(restoreLowerBound(input, BASE).lowerBound);
    expectFits(result, BASE, input);
  });

  it("LE-05 an item over a per-transaction byte limit names the key and the limit", () => {
    const big = { key: "huge-entry", entryBytes: 140000, keyBytes: 48 };
    const run = () => packRestore([...items(3, 100), big], BASE);
    expect(run).toThrow(EntryTooLargeError);
    expect(run).toThrow("huge-entry");
    expect(run).toThrow(/writeBytes/);
    try {
      run();
    } catch (err) {
      expect(err).toMatchObject({ key: "huge-entry", limit: "writeBytes", size: 140000 });
    }
    const readSmall = limitsWith({ txMaxDiskReadBytes: 1000 });
    expect(() => packRestore([{ key: "r", entryBytes: 2000, keyBytes: 48 }], readSmall)).toThrow(/readBytes/);
    const longKey = { key: "long-key", entryBytes: 100, keyBytes: 140000 };
    expect(() => packRestore([longKey], BASE)).toThrow(expect.objectContaining({ key: "long-key", limit: "txSize" }));
  });

  it("LE-06 the lowest of the entry limits is used", () => {
    const limits = limitsWith({ txMaxFootprintEntries: 100 });
    const input = items(300, 100);
    const result = packRestore(input, limits);
    expect(result.batches.map((b) => b.items.length)).toEqual([100, 100, 100]);
    expect(result).toMatchObject({ lowerBound: 3, bindingLimit: "entries", provenMinimal: true });
    expectFits(result, limits, input);

    const readEntries = limitsWith({ txMaxDiskReadEntries: 50 });
    expect(packRestore(input, readEntries).batches).toHaveLength(6);

    const writeEntries = limitsWith({ txMaxWriteLedgerEntries: 60 });
    expect(packRestore(input, writeEntries).batches).toHaveLength(5);
  });

  it("LE-07 key bytes plus overhead stay under the transaction size limit", () => {
    const limits = limitsWith({ txMaxSizeBytes: 20000 });
    const input = items(100, 200, 1000);
    const result = packRestore(input, limits);
    expect(result.bindingLimit).toBe("txSize");
    expect(result.lowerBound).toBe(Math.ceil(100000 / (20000 - 1024)));
    expect(result.provenMinimal).toBe(true);
    expectFits(result, limits, input);

    const options = { txOverheadBytes: 5000, marginRatio: 0.1 };
    expectFits(packRestore(input, limits, options), limits, input, options);
  });

  it("LE-08 same input twice gives the same batches in the same order", () => {
    const input = [...items(40, 2600, 48, "a"), ...items(300, 300, 60, "b"), ...items(5, 2600, 48, "c")];
    const first = packRestore(input, BASE);
    expect(packRestore(input, BASE)).toEqual(first);
    // Input order does not change the output either.
    expect(packRestore([...input].reverse(), BASE)).toEqual(first);
  });

  it("LE-09 reports both numbers and provenMinimal false when packing is worse than the bound", () => {
    const limits = limitsWith({ txMaxWriteBytes: 100 });
    const input = items(3, 60);
    const result = packRestore(input, limits, { marginRatio: 0 });
    expect(result.lowerBound).toBe(2);
    expect(result.batches).toHaveLength(3);
    expect(result.provenMinimal).toBe(false);
    expect(result.bindingLimit).toBe("writeBytes");
  });

  for (const network of ["mainnet", "testnet"]) {
    it(`LE-10 runs on the recorded ${network} config and every batch fits it`, () => {
      const limits = recordedLimits(network);
      // Deterministic spread of entry sizes up to the largest contract data entry.
      const maxEntry = Math.min(limits.contractDataEntrySizeBytes, limits.txMaxWriteBytes);
      const input = Array.from({ length: 450 }, (_, i) => ({
        key: `entry-${pad(i)}`,
        entryBytes: i % 97 === 0 ? maxEntry : 80 + ((i * 7919) % 3000),
        keyBytes: 40 + (i % 60),
      }));
      const result = packRestore(input, limits);
      expect(result.batches.length).toBeGreaterThanOrEqual(result.lowerBound);
      expect(result.batches.length).toBeLessThanOrEqual(result.lowerBound + 1);
      expectFits(result, limits, input);
    });
  }
});

describe("limit engine against the raw network limits", () => {
  for (const network of ["mainnet", "testnet"]) {
    it(`LE-11 a 131,172-byte contract code entry fits one transaction on the recorded ${network} config`, () => {
      const limits = recordedLimits(network);
      // Largest contract code on mainnet: 131,072 bytes of WASM plus entry framing.
      const code: PackItem = { key: "max-code", entryBytes: 131172, keyBytes: 60 };
      expect(code.entryBytes).toBeLessThanOrEqual(limits.txMaxWriteBytes);
      const result = packRestore([code], limits);
      expect(result.batches).toHaveLength(1);
      expect(result).toMatchObject({ lowerBound: 1, provenMinimal: true });
      // A margin does not turn away an entry the network accepts.
      const withMargin = packRestore([code], limits, { marginRatio: 0.02 });
      expect(withMargin.batches).toHaveLength(1);
    });
  }

  it("LE-12 provenMinimal is measured against the network limits, not against a margin", () => {
    const input = items(2, 65000);
    expect(packRestore(input, BASE).batches).toHaveLength(1);
    const withMargin = packRestore(input, BASE, { marginRatio: 0.02 });
    expect(withMargin.batches).toHaveLength(2);
    expect(withMargin.lowerBound).toBe(1);
    expect(withMargin.provenMinimal).toBe(false);
  });

  it("LE-15 a short list is searched past first fit down to the fewest batches", () => {
    // First fit decreasing needs 3 batches here. Two fit: 59,504 + 37,648 + 33,040 and 53,360 + 40,624 + 35,920.
    const sizes = [40624, 53360, 37648, 35920, 59504, 33040];
    const input = sizes.map((entryBytes, i) => ({ key: `big${i}`, entryBytes, keyBytes: 60 }));
    const result = packRestore(input, BASE);
    expectFits(result, BASE, input);
    expect(result.batches).toHaveLength(2);
    expect(result).toMatchObject({ lowerBound: 2, provenMinimal: true });
  });

  it("LE-13 entry data from the RPC is counted as a full ledger entry", () => {
    expect(fullEntryBytes(131164)).toBe(131172);
  });

  it("LE-14 every batch obeys limits that no source file could hold as a literal", () => {
    const odd = limitsWith({
      txMaxDiskReadEntries: 37,
      txMaxWriteLedgerEntries: 41,
      txMaxFootprintEntries: 43,
      txMaxDiskReadBytes: 9973,
      txMaxWriteBytes: 9967,
      txMaxSizeBytes: 9901,
    });
    const input = Array.from({ length: 300 }, (_, i) => ({
      key: `odd-${pad(i)}`,
      entryBytes: 50 + ((i * 131) % 700),
      keyBytes: 20 + (i % 30),
    }));
    const result = packRestore(input, odd, { txOverheadBytes: 0 });
    for (const batch of result.batches) {
      expect(batch.items.length).toBeLessThanOrEqual(37);
      expect(batch.writeBytes).toBeLessThanOrEqual(9967);
      expect(batch.readBytes).toBeLessThanOrEqual(9973);
      expect(batch.keyBytes).toBeLessThanOrEqual(9901);
    }
    expect(result.batches.flatMap((b) => b.items)).toHaveLength(300);
    expect(result.batches.length).toBeGreaterThanOrEqual(result.lowerBound);
  });
});

describe("limit engine input validation", () => {
  it("rejects a margin outside 0 to 0.5 and a negative overhead", () => {
    for (const marginRatio of [-0.01, 0.51, Number.NaN]) {
      expect(() => packRestore([], BASE, { marginRatio })).toThrow(RangeError);
    }
    expect(() => packRestore([], BASE, { txOverheadBytes: -1 })).toThrow(RangeError);
    expect(() => packRestore([], BASE, { marginRatio: 0.5 })).not.toThrow();
  });

  it("rejects bad limits, bad items and duplicate keys", () => {
    expect(() => packRestore([], limitsWith({ txMaxWriteBytes: 0 }))).toThrow(/txMaxWriteBytes/);
    expect(() => packRestore([], limitsWith({ txMaxSizeBytes: 1000 }))).toThrow(/txSize/);
    expect(() => packRestore([{ key: "", entryBytes: 1, keyBytes: 1 }], BASE)).toThrow(TypeError);
    expect(() => packRestore([{ key: "x", entryBytes: 1.5, keyBytes: 1 }], BASE)).toThrow(RangeError);
    expect(() => packRestore([...items(2, 10), ...items(1, 10)], BASE)).toThrow(/more than once/);
  });
});

function recordedLimits(network: string): NetworkLimits {
  const here = fileURLToPath(new URL(".", import.meta.url));
  const raw = JSON.parse(readFileSync(join(here, "fixtures", `config-${network}.json`), "utf8")) as {
    response: { result: { latestLedger: number; entries: { key: string; xdr: string; lastModifiedLedgerSeq: number }[] } };
  };
  const { entries, latestLedger } = raw.response.result;
  const decoded = entries.map((e) => ({
    key: xdr.LedgerKey.fromXDR(e.key, "base64"),
    val: xdr.LedgerEntryData.fromXDR(e.xdr, "base64"),
    lastModifiedLedgerSeq: e.lastModifiedLedgerSeq,
  }));
  return parseNetworkLimits(decoded, latestLedger);
}
