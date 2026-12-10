import { Account, Networks, Operation, SorobanDataBuilder, TransactionBuilder, xdr } from "@stellar/stellar-sdk";
import { describe, expect, it } from "vitest";
import { PROBE_SOURCE } from "../src/archive-probe.js";
import { balanceKey } from "../src/balance-keys.js";
import { buildExtendTx, simulateExtend } from "../src/extend-tx.js";
import { createExtendPlan, ExtendSimulationError, type CreateExtendPlanInput } from "../src/extend-planner.js";
import { formatExtendPlan } from "../src/extend-format.js";
import { contractDataKey, keyToBase64 } from "../src/ledger-keys.js";
import { LATEST } from "./helpers/chain-rpc.js";
import { createExtendChain, type ExtendChain } from "./helpers/extend-chain.js";
import { testContractId } from "./helpers/fake-rpc.js";

const NOW = new Date("2026-12-01T00:00:00.000Z");
const TARGET_LEDGERS = 518_400;
const LIVE_UNTIL = LATEST + TARGET_LEDGERS;

const keyFileOf = (c: ExtendChain, extra: Partial<CreateExtendPlanInput["keys"]> = {}): CreateExtendPlanInput["keys"] => ({
  persistent: c.keys,
  temporary: [],
  balances: [],
  ...extra,
});

function plan(c: ExtendChain, over: Partial<CreateExtendPlanInput> = {}) {
  return createExtendPlan({
    rpc: c.rpc,
    network: "testnet",
    contractId: c.contractId,
    keys: keyFileOf(c),
    keySources: ["key-file"],
    target: { kind: "days", text: "30" },
    now: () => NOW,
    ...over,
  });
}

describe("extend plan", () => {
  it("EP-01 splits 600 live entries into 2 transactions at the footprint limit, and sends nothing", async () => {
    const c = createExtendChain({ keys: 600 });
    const p = await plan(c);
    // 600 data keys, the instance and the code.
    expect(p.summary).toMatchObject({ keysChecked: 602, toExtend: 602, transactions: 2, lowerBound: 2, provenMinimal: true, bindingLimit: "footprintEntries" });
    expect(p.transactions.map((t) => t.entries)).toEqual([p.limits.txMaxFootprintEntries, 602 - p.limits.txMaxFootprintEntries]);
    expect(p.transactions.map((t) => t.index)).toEqual([1, 2]);
    expect(p.target).toMatchObject({ ledgers: TARGET_LEDGERS, liveUntilLedger: LIVE_UNTIL, maxEntryTtl: 3_110_400 });
    expect(p.target.approxDate).toBe("2026-12-31T00:00:00.000Z");
    expect(BigInt(p.summary.totalFee)).toBe(p.transactions.reduce((a, t) => a + BigInt(t.totalFee), 0n));
    expect(p.transactions[0]!.totalFee).toBe(String(BigInt(p.transactions[0]!.resourceFee) + 100n));
    expect(c.extendSimulations).toEqual(p.transactions.map((t) => t.entries));
    expect(c.sentExtends).toHaveLength(0);
    expect(c.chain.calls).not.toContain("sendTransaction");
  });

  it("EP-02 names every reason an entry is left out, and keeps TTL 0 entries that are live", async () => {
    const c = createExtendChain({ keys: 6 });
    const [past, archivedZero, archivedOld, ...rest] = c.keys as [xdr.LedgerKey, xdr.LedgerKey, xdr.LedgerKey, ...xdr.LedgerKey[]];
    c.setLiveUntil(past, LIVE_UNTIL);
    c.setLiveUntil(archivedZero, 0);
    c.setLiveUntil(archivedOld, 100);
    const zeroLive = contractDataKey(c.contractId, xdr.ScVal.scvSymbol("ZeroLive"));
    c.addZeroTtlLive(zeroLive);
    const tempKey = (name: string) => contractDataKey(c.contractId, xdr.ScVal.scvSymbol(name), xdr.ContractDataDurability.temporary());
    const [tempExpired, tempZero, tempLive] = [tempKey("Expired"), tempKey("Zero"), tempKey("Live")];
    c.addEntry(tempExpired, 100);
    c.addEntry(tempZero, 0);
    c.addEntry(tempLive, LATEST + 50);
    const gone = contractDataKey(c.contractId, xdr.ScVal.scvSymbol("Gone"));
    const token = testContractId(99);

    const p = await plan(c, {
      keys: { persistent: [...c.keys, zeroLive, gone], temporary: [tempExpired, tempZero, tempLive], balances: [token] },
    });
    const b64 = (...k: xdr.LedgerKey[]) => k.map(keyToBase64).sort();
    expect(p.skipped.alreadyNearTarget).toEqual(b64(past));
    expect(p.skipped.archived.slice().sort()).toEqual(b64(archivedZero, archivedOld));
    expect(p.skipped.expired).toEqual(b64(tempExpired));
    expect(p.skipped.missing.slice().sort()).toEqual(b64(gone));
    expect(p.skipped.balances).toEqual([keyToBase64(balanceKey(token, c.contractId))]);
    expect(p.skipped.unconfirmed).toEqual(b64(tempZero));
    // Extended: the three live data keys, the zero TTL live key, the live temporary key, the instance and the code.
    const sent = p.transactions.flatMap((t) => t.keys);
    expect(sent.slice().sort()).toEqual(expect.arrayContaining(b64(...rest, zeroLive, tempLive)));
    expect(p.summary.toExtend).toBe(rest.length + 2 + 2);
    const text = formatExtendPlan(p);
    expect(text).toContain("archived (run restore first)");
    expect(text).toContain("Archived entries need `restore` first");
  });

  it("EP-03 a batch the simulation rejects for resources is split in two and simulated again", async () => {
    const c = createExtendChain({ keys: 250, extendKeyLimit: 100 });
    const p = await plan(c);
    expect(p.summary.toExtend).toBe(252);
    expect(p.transactions.every((t) => t.entries <= 100)).toBe(true);
    expect(p.transactions).toHaveLength(4);
    expect(p.summary).toMatchObject({ lowerBound: 1, provenMinimal: false });
    // 252 fails, then 126 twice, then 63 four times.
    expect(c.extendSimulations).toEqual([252, 126, 63, 63, 126, 63, 63]);
    expect(c.extendSimulations[0]).toBe(252);
    expect(p.transactions.flatMap((t) => t.keys)).toHaveLength(252);
  });

  it("EP-02b an entry within the window of the target counts as near, one ledger below it is extended", async () => {
    const c = createExtendChain({ keys: 2 });
    const [near, short] = c.keys as [xdr.LedgerKey, xdr.LedgerKey];
    const window = 17_280;
    c.setLiveUntil(near, LIVE_UNTIL - window);
    c.setLiveUntil(short, LIVE_UNTIL - window - 1);
    const p = await plan(c);
    expect(p.target).toMatchObject({ skipWithinLedgers: window, nearTargetLedger: LIVE_UNTIL - window });
    expect(p.skipped.alreadyNearTarget).toEqual([keyToBase64(near)]);
    expect(p.transactions.flatMap((t) => t.keys)).toContain(keyToBase64(short));
    // No window: the same entry is extended.
    const exact = await plan(c, { skipWithinDays: "0" });
    expect(exact.skipped.alreadyNearTarget).toEqual([]);
    expect(formatExtendPlan(p)).toContain("already near the target");
    await expect(plan(c, { skipWithinDays: "30" })).rejects.toThrow("shorter than the target");
  });

  it("EP-02c a date target has no window by default, so an entry a ledger short of it is extended", async () => {
    const c = createExtendChain({ keys: 1 });
    const [short] = c.keys as [xdr.LedgerKey];
    c.setLiveUntil(short, LIVE_UNTIL - 1);
    const dated = await plan(c, { target: { kind: "date", text: "2026-12-31" } });
    expect(dated.target).toMatchObject({ ledgers: TARGET_LEDGERS, skipWithinLedgers: 0, nearTargetLedger: LIVE_UNTIL });
    expect(dated.transactions.flatMap((t) => t.keys)).toContain(keyToBase64(short));
    // The same entry is near a days target, and a date target takes a window when one is given.
    expect((await plan(c)).skipped.alreadyNearTarget).toContain(keyToBase64(short));
    const widened = await plan(c, { target: { kind: "date", text: "2026-12-31" }, skipWithinDays: "1" });
    expect(widened.skipped.alreadyNearTarget).toContain(keyToBase64(short));
  });

  it("EP-02d a short days or ledgers target keeps a window of a tenth of its length", async () => {
    const c = createExtendChain({ keys: 1 });
    const p = await plan(c, { target: { kind: "ledgers", text: "20000" } });
    expect(p.target).toMatchObject({ skipWithinLedgers: 2000, nearTargetLedger: LATEST + 20_000 - 2000 });
  });

  it("EP-04 a footprint with a read write key or a key that was not requested is rejected", async () => {
    for (const badFootprint of ["read-write", "foreign-key"] as const) {
      const c = createExtendChain({ keys: 3, badFootprint });
      await expect(plan(c)).rejects.toThrow(ExtendSimulationError);
      await expect(plan(c)).rejects.toThrow("keys that were not requested");
      // The error is not a resource error, so the batch is not split and simulated again.
      expect(c.extendSimulations).toEqual([5, 5]);
    }
  });

  it("EP-05 simulateExtend checks the footprint of the answer itself", async () => {
    const c = createExtendChain({ keys: 2 });
    const asked = c.keys;
    const tx = buildExtendTx({ source: new Account(PROBE_SOURCE, "0"), keys: asked, extendTo: 1000, networkPassphrase: Networks.TESTNET, inclusionFee: "100" });
    const ok = await simulateExtend(c.rpc, tx, asked);
    expect(ok).toMatchObject({ ok: true });
    // The same answer for a request that holds fewer keys has a key that was not asked for.
    const fewer = await simulateExtend(c.rpc, tx, asked.slice(0, 1));
    expect(fewer).toMatchObject({ ok: false, resourceLimit: false });
  });

  it("EP-05b a simulation whose assembled fee is not the inclusion fee plus the resource fee is rejected", async () => {
    const c = createExtendChain({ keys: 1 });
    const keys = c.keys;
    // The transaction already carries a resource fee of its own, which the assembly takes out of the inclusion fee.
    const data = new SorobanDataBuilder().setReadOnly(keys).setResourceFee(60n).build();
    const tx = new TransactionBuilder(new Account(PROBE_SOURCE, "0"), { fee: "100", networkPassphrase: Networks.TESTNET })
      .addOperation(Operation.extendFootprintTtl({ extendTo: 1000 }))
      .setSorobanData(data)
      .setTimeout(300)
      .build();
    const answer = new SorobanDataBuilder().setReadOnly(keys).setResourceFee(5844n).build();
    const server = {
      simulateTransaction: async () =>
        ({ _parsed: true, id: "1", latestLedger: 1, events: [], minResourceFee: "5844", transactionData: new SorobanDataBuilder(answer) }) as never,
    };
    await expect(simulateExtend(server, tx, keys)).resolves.toMatchObject({ ok: false, error: expect.stringMatching(/not the inclusion fee plus/) });
  });

  it("EP-06 nothing to extend gives no transaction", async () => {
    const c = createExtendChain({ keys: 3, liveUntil: LIVE_UNTIL + 10 });
    const p = await plan(c);
    expect(p.transactions).toEqual([]);
    expect(p.skipped.alreadyNearTarget).toHaveLength(5);
    expect(formatExtendPlan(p)).toContain("Nothing to extend");
  });

  it("EP-07 a target past the ceiling is refused before any entry is read or simulated", async () => {
    const c = createExtendChain({ keys: 3 });
    await expect(plan(c, { target: { kind: "days", text: "181" } })).rejects.toThrow("at most 3110399 ledgers (about 180 days)");
    expect(c.chain.calls.filter((x) => x === "simulateTransaction")).toHaveLength(0);
    expect(c.chain.fake.ledgerEntryCalls).toEqual([1]);
  });

  it("EP-08 refuses a contract that does not exist and an RPC on the wrong network", async () => {
    const c = createExtendChain({ keys: 1 });
    await expect(plan(c, { contractId: testContractId(5), keys: { persistent: [], temporary: [], balances: [] } })).rejects.toThrow("was not found on testnet");
    await expect(plan(c, { network: "mainnet" })).rejects.toThrow("expected");
    const main = createExtendChain({ keys: 1, passphrase: Networks.PUBLIC });
    await expect(plan(main)).rejects.toThrow("expected");
  });

  it("EP-09 the source of the simulation is the one given, or a fixed account that never signs", async () => {
    const c = createExtendChain({ keys: 1 });
    const p = await plan(c);
    expect(p.source).toMatch(/^G/);
    const given = await plan(c, { simulationSource: "GBZXN7PIRZGNMHGA7MUUUF4GWPY5AYPV6LY4UV2GL6VJGIQRXFDNMADI" });
    expect(given.source).toBe("GBZXN7PIRZGNMHGA7MUUUF4GWPY5AYPV6LY4UV2GL6VJGIQRXFDNMADI");
  });
});
