import { Address, rpc, xdr, type Transaction } from "@stellar/stellar-sdk";
import { describe, expect, it } from "vitest";
import { PROBE_SOURCE } from "../src/archive-probe.js";
import { balanceKey } from "../src/balance-keys.js";
import { codeKeyFromInstance, contractDataKey, instanceKey, keyToBase64 } from "../src/ledger-keys.js";
import { Networks } from "@stellar/stellar-sdk";
import {
  NOTE_ARCHIVED_BY_PROBE,
  NOTE_ISSUE_990,
  NOTE_NO_INSTANCE,
  NOTE_TEMPORARY_ZERO,
  NOTE_UNCONFIRMED,
  scanContract,
  sortEntries,
} from "../src/scanner.js";
import type { ScanEntry } from "../src/scan-types.js";
import type { RpcLike } from "../src/types.js";
import { configEntries, successSim } from "./helpers/chain-rpc.js";
import { contractDataEntry, createFakeRpc, instanceEntry, testContractId, type FakeEntry } from "./helpers/fake-rpc.js";

const LATEST = 5000;
const CONTRACT = testContractId(21);
const TOKEN = testContractId(22);
const WASM = Buffer.alloc(32, 9);

const item = (i: number): xdr.ScVal => xdr.ScVal.scvVec([xdr.ScVal.scvSymbol("Item"), xdr.ScVal.scvU32(i)]);
const persistentKey = (i: number): xdr.LedgerKey => contractDataKey(CONTRACT, item(i));
const temporaryKey = (i: number): xdr.LedgerKey => contractDataKey(CONTRACT, item(i), xdr.ContractDataDurability.temporary());

interface Setup {
  /** Entries other than the instance and the code. liveUntil of each, by key. */
  data?: Array<[xdr.LedgerKey, number]>;
  instanceLiveUntil?: number;
  codeLiveUntil?: number;
  noInstance?: boolean;
  stellarAsset?: boolean;
  /** Keys the simulated restore keeps in the footprint. Everything else counts as live. */
  archivedByProbe?: (key: string) => boolean;
  probeError?: string;
  /** Simulations with more keys than this fail with a resource error. */
  probeKeyLimit?: number;
}

function build(setup: Setup) {
  // The probe reads the batch size from the network config settings.
  const entries = new Map<string, FakeEntry>(configEntries());
  const instData = instanceEntry(CONTRACT, setup.stellarAsset ? undefined : WASM);
  if (!setup.noInstance) {
    entries.set(keyToBase64(instanceKey(CONTRACT)), { data: instData, liveUntil: setup.instanceLiveUntil ?? 9000 });
    const code = codeKeyFromInstance(instData);
    if (code) {
      entries.set(keyToBase64(code), {
        data: xdr.LedgerEntryData.contractCode(
          new xdr.ContractCodeEntry({ ext: new xdr.ContractCodeEntryExt(0), hash: WASM, code: Buffer.alloc(8, 1) }),
        ),
        liveUntil: setup.codeLiveUntil ?? 8000,
      });
    }
  }
  for (const [k, liveUntil] of setup.data ?? []) entries.set(keyToBase64(k), { data: contractDataEntry(k), liveUntil });
  const fake = createFakeRpc({ latestLedger: LATEST, entries });
  const simulations: Array<{ source: string; sequence: string; keys: string[] }> = [];
  const impl = {
    ...fake.rpc,
    async simulateTransaction(tx: Transaction) {
      const keys = tx.toEnvelope().v1().tx().ext().sorobanData().resources().footprint().readWrite();
      simulations.push({ source: tx.source, sequence: tx.sequence, keys: keys.map(keyToBase64) });
      if (setup.probeError) {
        return { _parsed: true, id: "1", latestLedger: LATEST, events: [], error: setup.probeError } as rpc.Api.SimulateTransactionErrorResponse;
      }
      if (setup.probeKeyLimit !== undefined && keys.length > setup.probeKeyLimit) {
        return { _parsed: true, id: "1", latestLedger: LATEST, events: [], error: "transaction exceeds the network resource limit" } as rpc.Api.SimulateTransactionErrorResponse;
      }
      return successSim(keys.filter((k) => setup.archivedByProbe?.(keyToBase64(k))), 3000);
    },
    async sendTransaction() {
      throw new Error("scan must never send a transaction");
    },
  } as unknown as RpcLike;
  return { rpc: impl, simulations };
}

const NO_KEYS = { persistent: [], temporary: [], balances: [] };

async function scan(setup: Setup, keys = NO_KEYS) {
  const env = build(setup);
  const result = await scanContract({
    rpc: env.rpc,
    network: "testnet",
    contractId: CONTRACT,
    keys,
    keySources: ["key-file"],
    now: () => new Date("2026-12-01T00:00:00.000Z"),
  });
  return { ...env, result };
}

const find = (entries: ScanEntry[], key: xdr.LedgerKey): ScanEntry => {
  const found = entries.find((e) => e.key === keyToBase64(key));
  if (!found) throw new Error("entry not in result");
  return found;
};

describe("scanContract states", () => {
  it("SC-01 gives the instance and the code row when no data key is listed", async () => {
    const { result } = await scan({});
    expect(result.entries.map((e) => e.kind).sort()).toEqual(["code", "instance"]);
    expect(result.entries.every((e) => e.state === "live" && e.contract === CONTRACT)).toBe(true);
    expect(result.latestLedger).toBe(LATEST);
    expect(result.scannedAt).toBe("2026-12-01T00:00:00.000Z");
    expect(result.summary).toEqual({ entries: 2, live: 2, archived: 0, expired: 0, missing: 0, ttlUnknown: 0 });
  });

  it("SC-02 labels live, archived, expired and missing entries and computes TTL", async () => {
    const live = persistentKey(1);
    const archived = persistentKey(2);
    const tempLive = temporaryKey(3);
    const tempExpired = temporaryKey(4);
    const missing = persistentKey(5);
    const { result, simulations } = await scan(
      { data: [[live, LATEST + 17_280], [archived, LATEST - 1000], [tempLive, LATEST], [tempExpired, LATEST - 1]] },
      { persistent: [live, archived, missing], temporary: [tempLive, tempExpired], balances: [] },
    );
    const e = result.entries;
    expect(find(e, live)).toMatchObject({ state: "live", durability: "persistent", ttlLedgers: 17_280, ttlDays: 1 });
    expect(find(e, archived)).toMatchObject({ state: "archived", liveUntilLedgerSeq: LATEST - 1000, ttlLedgers: -1000, ttlDays: -0.1 });
    expect(find(e, tempLive)).toMatchObject({ state: "live", durability: "temporary", ttlLedgers: 0, ttlDays: 0 });
    expect(find(e, tempExpired)).toMatchObject({ state: "expired", durability: "temporary", ttlLedgers: -1 });
    expect(find(e, missing)).toMatchObject({ state: "missing", liveUntilLedgerSeq: null, ttlLedgers: null, ttlDays: null });
    // No entry came back with TTL 0, so no simulation is needed.
    expect(simulations).toHaveLength(0);
  });

  it("SC-03 reports an archived instance and code from their TTL", async () => {
    const { result } = await scan({ instanceLiveUntil: 100, codeLiveUntil: 200 });
    expect(result.entries.map((e) => e.state)).toEqual(["archived", "archived"]);
    expect(result.summary.archived).toBe(2);
  });

  it("SC-04 has no code row for a Stellar asset contract, and reports a missing instance with a note", async () => {
    const sac = await scan({ stellarAsset: true });
    expect(sac.result.entries.map((e) => e.kind)).toEqual(["instance"]);
    const none = await scan({ noInstance: true });
    expect(none.result.entries).toHaveLength(1);
    expect(none.result.entries[0]).toMatchObject({ kind: "instance", state: "missing", note: NOTE_NO_INSTANCE });
  });

  it("SC-05 builds the balance row in the token contract and keeps the scanned contract as holder", async () => {
    const bal = balanceKey(TOKEN, CONTRACT);
    const { result } = await scan({ data: [[bal, LATEST + 100]] }, { persistent: [], temporary: [], balances: [TOKEN] });
    expect(find(result.entries, bal)).toMatchObject({ kind: "balance", durability: "persistent", state: "live", contract: TOKEN });
  });

  it("SC-06a gives one instance row, probed once, when a key source lists the instance key", async () => {
    const inst = instanceKey(CONTRACT);
    const { result, simulations } = await scan(
      { instanceLiveUntil: 0, archivedByProbe: () => true },
      { persistent: [inst], temporary: [], balances: [] },
    );
    expect(result.entries.filter((e) => e.key === keyToBase64(inst))).toHaveLength(1);
    expect(result.entries.find((e) => e.key === keyToBase64(inst))?.kind).toBe("instance");
    const probed = simulations.flatMap((s) => s.keys).filter((k) => k === keyToBase64(inst));
    expect(probed).toHaveLength(1);
  });

  it("SC-06 labels a key listed as data and as a balance once, as a balance", async () => {
    const bal = balanceKey(TOKEN, CONTRACT);
    const { result } = await scan({ data: [[bal, LATEST + 1]] }, { persistent: [bal], temporary: [], balances: [TOKEN] });
    expect(result.entries.filter((e) => e.key === keyToBase64(bal))).toEqual([expect.objectContaining({ kind: "balance" })]);
  });
});

describe("scanContract TTL 0 probe", () => {
  const zero = [persistentKey(1), persistentKey(2)];
  const keys = { persistent: zero, temporary: [], balances: [] };
  const data: Array<[xdr.LedgerKey, number]> = zero.map((k) => [k, 0]);

  it("SC-07 marks a TTL 0 entry archived when the restore simulation keeps it, live when it drops it", async () => {
    const archivedKey = keyToBase64(zero[0]!);
    const { result, simulations } = await scan({ data, archivedByProbe: (k) => k === archivedKey }, keys);
    expect(find(result.entries, zero[0]!)).toMatchObject({
      state: "archived",
      liveUntilLedgerSeq: 0,
      ttlLedgers: 0,
      note: NOTE_ARCHIVED_BY_PROBE,
    });
    expect(find(result.entries, zero[1]!)).toMatchObject({
      state: "ttl-unknown",
      liveUntilLedgerSeq: 0,
      ttlLedgers: null,
      ttlDays: null,
      note: NOTE_ISSUE_990,
    });
    expect(simulations).toHaveLength(1);
    expect(simulations[0]).toMatchObject({ source: PROBE_SOURCE, sequence: "1" });
  });

  it("SC-08 marks TTL 0 entries ttl-unknown, never archived, when the simulation errors", async () => {
    const { result } = await scan({ data, probeError: "host error" }, keys);
    for (const k of zero) expect(find(result.entries, k)).toMatchObject({ state: "ttl-unknown", note: NOTE_UNCONFIRMED });
    expect(result.summary.archived).toBe(0);
  });

  it("SC-09 marks them ttl-unknown when the RPC throws during the simulation", async () => {
    const env = build({ data });
    const broken = { ...env.rpc, simulateTransaction: () => Promise.reject(new Error("socket hang up")) } as unknown as RpcLike;
    const result = await scanContract({ rpc: broken, network: "testnet", contractId: CONTRACT, keys, keySources: ["key-file"] });
    expect(find(result.entries, zero[0]!)).toMatchObject({ state: "ttl-unknown", note: NOTE_UNCONFIRMED });
  });

  it("SC-10 probes the instance and the code too when they come back with TTL 0", async () => {
    const { result } = await scan({ instanceLiveUntil: 0, codeLiveUntil: 0, archivedByProbe: () => false });
    expect(result.entries.map((e) => e.state)).toEqual(["ttl-unknown", "ttl-unknown"]);
  });

  it("SC-11 probes at most 200 keys per simulation", async () => {
    const many = Array.from({ length: 450 }, (_, i) => persistentKey(i));
    const { simulations, result } = await scan(
      { data: many.map((k) => [k, 0] as [xdr.LedgerKey, number]), archivedByProbe: () => true },
      { persistent: many, temporary: [], balances: [] },
    );
    expect(simulations.map((s) => s.keys.length)).toEqual([200, 200, 50]);
    expect(result.summary.archived).toBe(450);
  });

  it("SC-12 splits a simulation that fails on a resource limit and still decides every key", async () => {
    const many = Array.from({ length: 60 }, (_, i) => persistentKey(i));
    const { simulations, result } = await scan(
      { data: many.map((k) => [k, 0] as [xdr.LedgerKey, number]), archivedByProbe: () => true, probeKeyLimit: 20 },
      { persistent: many, temporary: [], balances: [] },
    );
    expect(Math.max(...simulations.map((s) => s.keys.length))).toBe(60);
    expect(result.summary.archived).toBe(60);
  });

  it("SC-13a leaves TTL 0 entries unconfirmed when the network limits cannot be read", async () => {
    const env = build({ data });
    const noLimits = {
      ...env.rpc,
      getLedgerEntries: async (...k: xdr.LedgerKey[]) => {
        const res = await env.rpc.getLedgerEntries(...k);
        const config = k.some((key) => key.switch().value === xdr.LedgerEntryType.configSetting().value);
        return config ? { ...res, entries: [] } : res;
      },
    } as unknown as RpcLike;
    const result = await scanContract({ rpc: noLimits, network: "testnet", contractId: CONTRACT, keys: { ...keys, persistent: zero }, keySources: ["key-file"] });
    expect(result.summary).toMatchObject({ archived: 0, ttlUnknown: 2 });
  });

  it("SC-13 does not probe a temporary entry and leaves TTL 0 unconfirmed", async () => {
    const t = temporaryKey(1);
    const { result, simulations } = await scan({ data: [[t, 0]] }, { persistent: [], temporary: [t], balances: [] });
    expect(find(result.entries, t)).toMatchObject({ state: "ttl-unknown", note: NOTE_TEMPORARY_ZERO });
    expect(simulations).toHaveLength(0);
  });

  it("SC-14 refuses the wrong network before reading entries", async () => {
    const wrong = createFakeRpc({ passphrase: Networks.PUBLIC });
    await expect(
      scanContract({ rpc: wrong.rpc, network: "testnet", contractId: CONTRACT, keys: NO_KEYS, keySources: ["key-file"] }),
    ).rejects.toThrow(/expected/);
    expect(wrong.calls).toEqual(["getNetwork"]);
  });
});

describe("sortEntries", () => {
  const e = (state: ScanEntry["state"], ttl: number | null, key: string): ScanEntry => ({
    kind: "data",
    durability: state === "expired" ? "temporary" : "persistent",
    state,
    liveUntilLedgerSeq: ttl,
    ttlLedgers: ttl,
    ttlDays: ttl,
    key,
    contract: CONTRACT,
  });

  it("SC-15 puts archived, expired and missing first, then ttl-unknown, then live by TTL, ties by key", () => {
    const sorted = sortEntries([
      e("live", 50, "b"),
      e("live", 10, "z"),
      e("live", 10, "a"),
      e("ttl-unknown", null, "u"),
      e("missing", null, "m"),
      e("expired", -5, "x"),
      e("archived", -9, "q"),
      e("archived", -9, "p"),
    ]);
    expect(sorted.map((s) => `${s.state}:${s.key}`)).toEqual([
      "archived:p",
      "archived:q",
      "expired:x",
      "missing:m",
      "ttl-unknown:u",
      "live:a",
      "live:z",
      "live:b",
    ]);
  });
});

describe("balanceKey", () => {
  it("SC-16 matches the key the Stellar Asset Contract uses: Vec[Symbol Balance, Address]", () => {
    const expected = xdr.LedgerKey.contractData(
      new xdr.LedgerKeyContractData({
        contract: new Address(TOKEN).toScAddress(),
        key: xdr.ScVal.scvVec([xdr.ScVal.scvSymbol("Balance"), xdr.ScVal.scvAddress(new Address(CONTRACT).toScAddress())]),
        durability: xdr.ContractDataDurability.persistent(),
      }),
    );
    expect(keyToBase64(balanceKey(TOKEN, CONTRACT))).toBe(keyToBase64(expected));
  });

  it("SC-16 produces the same ScVal layout as a recorded balance key of an account holder", () => {
    // Recorded from the Stellar Asset Contract: the same layout with an account address as holder.
    const recorded = xdr.ScVal.fromXDR(
      "AAAAEAAAAAEAAAACAAAADwAAAAdCYWxhbmNlAAAAABIAAAAAAAAAAJ6StyAEcbzoDPxrceRre4gZ8gecLlcVTMnXX73jUTTP",
      "base64",
    );
    const ours = balanceKey(TOKEN, CONTRACT).contractData().key();
    expect(ours.vec()!.length).toBe(recorded.vec()!.length);
    expect(ours.vec()![0]!.toXDR("base64")).toBe(recorded.vec()![0]!.toXDR("base64"));
    expect(ours.vec()![1]!.switch().name).toBe("scvAddress");
    expect(ours.vec()![1]!.address().switch().name).toBe("scAddressTypeContract");
  });

  it("SC-16 refuses an invalid holder or token", () => {
    expect(() => balanceKey(TOKEN, "CBAD")).toThrow(/invalid contract ID/);
    expect(() => balanceKey("CBAD", CONTRACT)).toThrow(/invalid contract ID/);
  });
});
