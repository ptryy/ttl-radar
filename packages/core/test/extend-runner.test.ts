import { Keypair, Networks, xdr } from "@stellar/stellar-sdk";
import { describe, expect, it } from "vitest";
import { createExtendPlan } from "../src/extend-planner.js";
import { runExtend, type RunExtendInput } from "../src/extend-runner.js";
import { loadSigner } from "../src/signer.js";
import { LATEST } from "./helpers/chain-rpc.js";
import { createExtendChain, type ExtendChain, type ExtendChainOptions } from "./helpers/extend-chain.js";

const NOW = new Date("2026-12-01T00:00:00.000Z");
const secret = Keypair.random().secret();
const signer = () => loadSigner({ env: { TTL_RADAR_SECRET: secret } });
const noSleep = async () => {};

async function setup(options: Partial<ExtendChainOptions> = {}, network: "testnet" | "mainnet" = "testnet") {
  const c = createExtendChain({ keys: 600, passphrase: network === "mainnet" ? Networks.PUBLIC : undefined, ...options });
  const plan = await createExtendPlan({
    rpc: c.rpc,
    network,
    contractId: c.contractId,
    keys: { persistent: c.keys, temporary: [], balances: [] },
    keySources: ["key-file"],
    target: { kind: "days", text: "30" },
    now: () => NOW,
  });
  return { c, plan };
}

const run = (c: ExtendChain, plan: RunExtendInput["plan"], over: Partial<RunExtendInput> = {}) =>
  runExtend({ rpc: c.rpc, plan, signer: signer(), sleep: noSleep, ...over });

describe("extend run", () => {
  it("XR-01 sends the transactions in order, each read and simulated again right before sending", async () => {
    const { c, plan } = await setup();
    expect(plan.transactions).toHaveLength(2);
    c.chain.calls.length = 0;
    const report = await run(c, plan);

    expect(report.complete).toBe(true);
    expect(report.sent.map((s) => s.index)).toEqual([1, 2]);
    expect(report.sent.map((s) => s.hash)).toEqual(c.sentExtends.map((s) => s.hash));
    const firstSend = c.chain.calls.indexOf("sendTransaction");
    expect(c.chain.calls.slice(0, firstSend).filter((x) => x === "simulateTransaction").length).toBeGreaterThan(0);
    expect(c.chain.calls[firstSend - 1]).toBe("simulateTransaction");
    expect(c.sentExtends.map((s) => BigInt(s.sequence))).toEqual([101n, 102n]);
    expect(c.sentExtends.every((s) => s.signed && s.extendTo === plan.target.ledgers)).toBe(true);
    for (const k of c.keys) expect(c.liveUntilOf(k)).toBe(LATEST + plan.target.ledgers);
  });

  it("XR-02 running again continues from the state and pays for nothing that is done", async () => {
    const { c, plan } = await setup();
    await run(c, plan);
    const again = await run(c, plan);
    expect(again.skipped.map((s) => s.index)).toEqual([1, 2]);
    expect(again.sent).toEqual([]);
    expect(again.complete).toBe(true);
    expect(c.sentExtends).toHaveLength(2);
  });

  it("XR-03 drops entries that someone else extended after the plan, and skips a batch with none left", async () => {
    const { c, plan } = await setup();
    const first = plan.transactions[0]!.keys;
    const second = plan.transactions[1]!.keys;
    // The batches also hold the instance and the code entry, so the keys are decoded from the plan.
    const done = [...first.slice(0, 100), ...second].map((k) => xdr.LedgerKey.fromXDR(k, "base64"));
    for (const k of done) c.setLiveUntil(k, plan.target.liveUntilLedger);
    const report = await run(c, plan);
    expect(report.sent.map((s) => s.index)).toEqual([1]);
    expect(report.skipped).toEqual([{ index: 2, reason: "already-extended" }]);
    expect(c.sentExtends).toHaveLength(1);
    expect(c.sentExtends[0]!.keys).toHaveLength(first.length - 100);
    expect(c.sentExtends[0]!.keys.some((k) => second.includes(k))).toBe(false);
  });

  it("XR-03b the re-read counts an entry at the edge of the window as done, and one ledger below it as not", async () => {
    const { c, plan } = await setup({ keys: 10 });
    const [only] = plan.transactions;
    const decoded = only!.keys.map((k) => xdr.LedgerKey.fromXDR(k, "base64"));
    const edge = plan.target.nearTargetLedger;
    decoded.forEach((k, i) => c.setLiveUntil(k, i === 0 ? edge - 1 : edge));
    const report = await run(c, plan);
    expect(report.sent).toHaveLength(1);
    expect(c.sentExtends[0]!.keys).toEqual([only!.keys[0]]);
  });

  it("XR-04 stops before signing when the fee already counted plus the next maximum passes the ceiling", async () => {
    const { c, plan } = await setup({ feeCharged: 40_000 });
    const report = await run(c, plan, { maxTotalFeeStroops: 50_000n });
    expect(report.stoppedByFeeCeiling).toMatchObject({ index: 2, countedFee: "40000", maxTotalFee: "50000" });
    expect(report.complete).toBe(false);
    expect(c.sentExtends.map((s) => s.signed)).toEqual([true]);
    expect(report.sent).toHaveLength(1);
    // The next run, with room for the rest, sends only what is left.
    const rest = await run(c, plan, { maxTotalFeeStroops: 1_000_000n });
    expect(rest.sent.map((s) => s.index)).toEqual([2]);
    expect(rest.skipped.map((s) => s.index)).toEqual([1]);
  });

  it("XR-05 on mainnet each sent transaction counts at its maximum, and a ceiling is required", async () => {
    const { c, plan } = await setup({}, "mainnet");
    await expect(run(c, plan)).rejects.toThrow("--max-total-fee");
    expect(c.sentExtends).toHaveLength(0);
    // The first transaction can cost up to 45,100 stroops, and the charged fee is only 4,000.
    const report = await run(c, plan, { maxTotalFeeStroops: 60_000n });
    expect(report.stoppedByFeeCeiling).toMatchObject({ index: 2, countedFee: "45100" });
  });

  it("XR-06 a simulation that fails at send time stops the run before anything is signed", async () => {
    const { c, plan } = await setup({ keys: 10 });
    const failing = { ...c.rpc, simulateTransaction: async () => ({ _parsed: true, id: "1", latestLedger: LATEST, events: [], error: "boom" }) };
    const report = await runExtend({ rpc: failing as never, plan, signer: signer(), sleep: noSleep });
    expect(report.failed).toMatchObject({ index: 1 });
    expect(report.failed?.reason).toContain("simulation failed: boom");
    expect(c.sentExtends).toHaveLength(0);
  });

  it("XR-07 neither the report nor the log holds the secret", async () => {
    const { c, plan } = await setup({ keys: 10 });
    const logs: string[] = [];
    const report = await run(c, plan, { logger: { info: (m) => logs.push(m), warn: (m) => logs.push(m) } });
    expect(JSON.stringify(report) + logs.join("\n")).not.toContain(secret);
    expect(logs[0]).toContain(`${plan.transactions.length} transactions`);
    expect(logs[0]).toContain(signer().publicKey);
  });

  it("XR-08 refuses an RPC on another network and a bad inclusion fee before anything is sent", async () => {
    const { c, plan } = await setup({ keys: 10 });
    await expect(run(c, { ...plan, networkPassphrase: Networks.PUBLIC })).rejects.toThrow("expected");
    await expect(run(c, plan, { inclusionFee: "0" })).rejects.toThrow("inclusion fee");
    expect(c.sentExtends).toHaveLength(0);
  });
});
