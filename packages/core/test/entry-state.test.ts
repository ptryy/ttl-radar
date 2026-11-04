import { describe, expect, it } from "vitest";
import { xdr } from "@stellar/stellar-sdk";
import { RPC_KEYS_PER_REQUEST, UnexpectedRpcEntryError, readEntryStates, readInstance } from "../src/entry-state.js";
import { codeKeyFromInstance, contractDataKey, instanceKey, keyToBase64 } from "../src/ledger-keys.js";
import { contractDataEntry, createFakeRpc, instanceEntry, testContractId, type FakeEntry } from "./helpers/fake-rpc.js";

const CONTRACT = testContractId(3);
const LATEST = 5000;

function dataKey(i: number): xdr.LedgerKey {
  return contractDataKey(CONTRACT, xdr.ScVal.scvVec([xdr.ScVal.scvSymbol("Item"), xdr.ScVal.scvU32(i)]));
}

function store(keys: xdr.LedgerKey[], liveUntil: (i: number) => number): Map<string, FakeEntry> {
  return new Map(keys.map((k, i) => [keyToBase64(k), { data: contractDataEntry(k), liveUntil: liveUntil(i) }]));
}

describe("readEntryStates", () => {
  it("ST-01 gives live, archived and missing entries the right status", async () => {
    const [live, edge, archived, archivedZero, missing] = [0, 1, 2, 3, 4].map(dataKey) as xdr.LedgerKey[];
    const entries = store([live!, edge!, archived!, archivedZero!], (i) => [LATEST + 100, LATEST, LATEST - 1, 0][i]!);
    const fake = createFakeRpc({ latestLedger: LATEST, entries });
    const result = await readEntryStates(fake.rpc, [live!, edge!, archived!, archivedZero!, missing!]);
    expect(result.latestLedger).toBe(LATEST);
    expect(result.states.map((s) => s.status)).toEqual(["live", "live", "archived", "archived", "missing"]);
    expect(result.states[2]?.liveUntilLedgerSeq).toBe(LATEST - 1);
    expect(result.states[4]?.entryBytes).toBeUndefined();
    expect(result.states[4]?.liveUntilLedgerSeq).toBeUndefined();
  });

  it("ST-01 sizes the full ledger entry and the key", async () => {
    const key = dataKey(0);
    const data = contractDataEntry(key, xdr.ScVal.scvBytes(Buffer.alloc(64)));
    const fake = createFakeRpc({ latestLedger: LATEST, entries: new Map([[keyToBase64(key), { data, liveUntil: 1 }]]) });
    const [state] = (await readEntryStates(fake.rpc, [key])).states;
    const full = new xdr.LedgerEntry({ lastModifiedLedgerSeq: 1, data, ext: new xdr.LedgerEntryExt(0) });
    expect(state?.entryBytes).toBe(full.toXDR().length);
    expect(state?.entryBytes).toBe(data.toXDR().length + 8);
    expect(state?.keyBytes).toBe(key.toXDR().length);
  });

  it("ST-02 rejects a key that was not requested", async () => {
    const asked = dataKey(0);
    const extra = dataKey(1);
    const fake = createFakeRpc({
      latestLedger: LATEST,
      transformLedgerEntries: (res) => ({
        ...res,
        entries: [...res.entries, { key: extra, val: contractDataEntry(extra), liveUntilLedgerSeq: 1 }],
      }),
    });
    await expect(readEntryStates(fake.rpc, [asked])).rejects.toBeInstanceOf(UnexpectedRpcEntryError);
  });

  it("ST-02 rejects a key returned twice or with an entry of another type", async () => {
    const key = dataKey(0);
    const twice = createFakeRpc({
      entries: store([key], () => LATEST),
      transformLedgerEntries: (res) => ({ ...res, entries: [...res.entries, ...res.entries] }),
    });
    await expect(readEntryStates(twice.rpc, [key])).rejects.toThrow(/returned twice/);
    const codeData = xdr.LedgerEntryData.contractCode(
      new xdr.ContractCodeEntry({ ext: new xdr.ContractCodeEntryExt(0), hash: Buffer.alloc(32), code: Buffer.alloc(4) }),
    );
    const wrongType = createFakeRpc({ entries: new Map([[keyToBase64(key), { data: codeData, liveUntil: LATEST }]]) });
    await expect(readEntryStates(wrongType.rpc, [key])).rejects.toThrow(/does not match the key/);
  });

  it("ST-02 rejects a body that belongs to another key", async () => {
    const key = dataKey(0);
    const swappedData = createFakeRpc({
      entries: new Map([[keyToBase64(key), { data: contractDataEntry(dataKey(1)), liveUntil: LATEST }]]),
    });
    await expect(readEntryStates(swappedData.rpc, [key])).rejects.toThrow(/does not belong to the requested key/);
    const otherInstance = createFakeRpc({
      entries: new Map([
        [keyToBase64(instanceKey(CONTRACT)), { data: instanceEntry(testContractId(4), Buffer.alloc(32, 0xab)), liveUntil: LATEST }],
      ]),
    });
    await expect(readInstance(otherInstance.rpc, CONTRACT)).rejects.toThrow(/does not belong to the requested key/);
    const codeKey = xdr.LedgerKey.contractCode(new xdr.LedgerKeyContractCode({ hash: Buffer.alloc(32, 1) }));
    const codeBody = xdr.LedgerEntryData.contractCode(
      new xdr.ContractCodeEntry({ ext: new xdr.ContractCodeEntryExt(0), hash: Buffer.alloc(32, 2), code: Buffer.alloc(4) }),
    );
    const swappedCode = createFakeRpc({ entries: new Map([[keyToBase64(codeKey), { data: codeBody, liveUntil: LATEST }]]) });
    await expect(readEntryStates(swappedCode.rpc, [codeKey])).rejects.toThrow(/does not belong to the requested key/);
  });

  it("ST-02 rejects a response without a valid ledger number", async () => {
    const key = dataKey(0);
    const fake = createFakeRpc({
      entries: store([key], () => LATEST),
      transformLedgerEntries: (res) => ({ ...res, latestLedger: Number.NaN }),
    });
    await expect(readEntryStates(fake.rpc, [key])).rejects.toThrow(/latestLedger/);
  });

  it("ST-03 reads more than one page and gives every key a status", async () => {
    const keys = Array.from({ length: RPC_KEYS_PER_REQUEST * 2 + 50 }, (_, i) => dataKey(i));
    const stored = keys.filter((_, i) => i % 3 !== 0);
    const entries = store(stored, (i) => (i % 2 === 0 ? LATEST + 10 : LATEST - 10));
    const fake = createFakeRpc({ latestLedger: LATEST, entries });
    const result = await readEntryStates(fake.rpc, keys);
    expect(fake.ledgerEntryCalls).toEqual([RPC_KEYS_PER_REQUEST, RPC_KEYS_PER_REQUEST, 50]);
    expect(result.states.map((s) => s.key)).toEqual(keys.map(keyToBase64));
    const counts = { live: 0, archived: 0, missing: 0 };
    for (const s of result.states) counts[s.status] += 1;
    expect(counts.missing).toBe(keys.length - stored.length);
    expect(counts.live + counts.archived).toBe(stored.length);
  });

  it("ST-03 judges every page against the highest latest ledger seen", async () => {
    const keys = Array.from({ length: RPC_KEYS_PER_REQUEST + 1 }, (_, i) => dataKey(i));
    const entries = store(keys, () => LATEST + 5);
    let call = 0;
    const fake = createFakeRpc({
      entries,
      transformLedgerEntries: (res) => ({ ...res, latestLedger: call++ === 0 ? LATEST : LATEST + 10 }),
    });
    const result = await readEntryStates(fake.rpc, keys);
    expect(result.latestLedger).toBe(LATEST + 10);
    expect(result.states.every((s) => s.status === "archived")).toBe(true);
  });

  it("ST-03 reads duplicate keys once and handles an empty list", async () => {
    const key = dataKey(0);
    const fake = createFakeRpc({ latestLedger: LATEST, entries: store([key], () => LATEST) });
    const result = await readEntryStates(fake.rpc, [key, dataKey(0)]);
    expect(result.states).toHaveLength(1);
    const empty = await readEntryStates(fake.rpc, []);
    expect(empty).toEqual({ latestLedger: LATEST, states: [] });
    expect(fake.calls).toEqual(["getLedgerEntries", "getLatestLedger"]);
  });
});

describe("readInstance", () => {
  it("KF-04 returns the instance entry so the code key can be derived, even when archived", async () => {
    const key = instanceKey(CONTRACT);
    const data = instanceEntry(CONTRACT, Buffer.alloc(32, 5));
    const fake = createFakeRpc({ latestLedger: LATEST, entries: new Map([[keyToBase64(key), { data, liveUntil: 0 }]]) });
    const read = await readInstance(fake.rpc, CONTRACT);
    expect(keyToBase64(read.key)).toBe(keyToBase64(key));
    expect(read.state.status).toBe("archived");
    expect(read.data?.toXDR("base64")).toBe(data.toXDR("base64"));
  });

  it("KF-04 accepts entries made by another copy of the SDK and still derives the code key", async () => {
    const key = instanceKey(CONTRACT);
    const data = instanceEntry(CONTRACT, Buffer.alloc(32, 6));
    // Stands in for a value from the CJS build: same bytes, different objects.
    const foreign = { toXDR: () => data.toXDR(), switch: () => ({ name: "contractData", value: 6 }) };
    const fake = createFakeRpc({
      latestLedger: LATEST,
      transformLedgerEntries: (res) => ({
        ...res,
        entries: [{ key, val: foreign as unknown as xdr.LedgerEntryData, liveUntilLedgerSeq: LATEST + 1 }],
      }),
    });
    const read = await readInstance(fake.rpc, CONTRACT);
    expect(read.state.status).toBe("live");
    expect(read.data && codeKeyFromInstance(read.data)?.contractCode().hash().equals(Buffer.alloc(32, 6))).toBe(true);
  });

  it("KF-04 reports a missing instance without data", async () => {
    const read = await readInstance(createFakeRpc({ latestLedger: LATEST }).rpc, CONTRACT);
    expect(read.state.status).toBe("missing");
    expect(read.data).toBeUndefined();
  });
});
