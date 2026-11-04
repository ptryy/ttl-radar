import { Keypair, Networks, Transaction, xdr } from "@stellar/stellar-sdk";
import { describe, expect, it } from "vitest";
import { keyToBase64 } from "../src/ledger-keys.js";
import { createPlan } from "../src/planner.js";
import { runRestore, type RestoreMode } from "../src/restorer.js";
import { loadSigner } from "../src/signer.js";
import type { Plan } from "../src/types.js";
import { createChain, type Chain } from "./helpers/chain-rpc.js";

async function planFor(chain: Chain): Promise<Plan> {
  return createPlan({
    rpc: chain.rpc,
    network: "testnet",
    contractId: chain.contractId,
    keys: chain.dataKeys,
    keySource: "key-file",
  });
}

const secret = Keypair.random().secret();
const signMode = (): RestoreMode => ({ kind: "sign", signer: loadSigner({ env: { TTL_RADAR_SECRET: secret } }) });
const noSleep = async () => {};

// 450 data keys and the contract code make 3 transactions of at most 200 entries.
const threeTx = () => createChain({ archivedKeys: 450 });

describe("restore", () => {
  it("RS-01 sends the 3 transactions of a plan in order, each simulated right before sending", async () => {
    const chain = threeTx();
    const plan = await planFor(chain);
    expect(plan.transactions).toHaveLength(3);
    chain.calls.length = 0;
    const report = await runRestore({ rpc: chain.rpc, plan, mode: signMode(), sleep: noSleep });

    expect(report.complete).toBe(true);
    expect(report.sent.map((s) => s.index)).toEqual([1, 2, 3]);
    expect(report.sent.map((s) => s.hash)).toEqual(chain.sent.map((s) => s.hash));
    // Every send is directly preceded by a simulation, and by a state read before that.
    const firstSend = chain.calls.indexOf("sendTransaction");
    expect(chain.calls.slice(firstSend - 2, firstSend)).toEqual(["getLedgerEntries", "simulateTransaction"]);
    let simsBeforeSend = 0;
    for (const c of chain.calls) {
      if (c === "simulateTransaction") simsBeforeSend += 1;
      if (c === "sendTransaction") {
        expect(simsBeforeSend).toBeGreaterThan(0);
        simsBeforeSend -= 1;
      }
    }
    expect(simsBeforeSend).toBe(0);
    // Sequence numbers rise by one and each transaction carries a signature.
    const seq = chain.sent.map((s) => BigInt(s.sequence));
    expect(seq).toEqual([101n, 102n, 103n]);
    expect(chain.sent.every((s) => s.signed)).toBe(true);
    for (const k of chain.dataKeys) expect(chain.isLive(k)).toBe(true);
  });

  it("RS-02 drops entries that became live and skips a batch with nothing left", async () => {
    const chain = threeTx();
    const plan = await planFor(chain);
    // The whole second batch and half of the third restore on their own before the run.
    const second = plan.transactions[1]!.keys.map((k) => xdr.LedgerKey.fromXDR(k, "base64"));
    const third = plan.transactions[2]!.keys.map((k) => xdr.LedgerKey.fromXDR(k, "base64"));
    chain.restoreOutOfBand(second);
    chain.restoreOutOfBand(third.slice(0, Math.floor(third.length / 2)));
    const report = await runRestore({ rpc: chain.rpc, plan, mode: signMode(), sleep: noSleep });

    expect(report.skipped).toEqual([{ index: 2, reason: "already-live" }]);
    expect(report.sent.map((s) => s.index)).toEqual([1, 3]);
    expect(chain.sent[1]!.keys.length).toBe(third.length - Math.floor(third.length / 2));
    expect(chain.sent[1]!.keys.every((k) => !second.map(keyToBase64).includes(k))).toBe(true);
    expect(report.complete).toBe(true);
  });

  it("RS-03 stops before the transaction that would pass the fee ceiling and signs nothing above it", async () => {
    const chain = threeTx();
    const plan = await planFor(chain);
    const first = BigInt(plan.transactions[0]!.totalFee);
    const second = BigInt(plan.transactions[1]!.totalFee);
    const ceiling = first + second + 1n;
    const report = await runRestore({ rpc: chain.rpc, plan, mode: signMode(), maxTotalFeeStroops: ceiling, sleep: noSleep });

    expect(report.sent.map((s) => s.index)).toEqual([1, 2]);
    expect(report.complete).toBe(false);
    expect(report.stoppedByFeeCeiling).toMatchObject({ index: 3, maxTotalFee: ceiling.toString() });
    // 2 transactions were sent, the third never reached the signer or the network.
    expect(chain.sent).toHaveLength(2);
    expect(BigInt(report.totalFee)).toBeLessThanOrEqual(ceiling);
    expect(BigInt(report.stoppedByFeeCeiling!.spent) + BigInt(report.stoppedByFeeCeiling!.nextMaxFee)).toBeGreaterThan(ceiling);
  });

  it("RS-03 a ceiling equal to the plan total lets the whole plan run", async () => {
    const chain = threeTx();
    const plan = await planFor(chain);
    const report = await runRestore({
      rpc: chain.rpc,
      plan,
      mode: signMode(),
      maxTotalFeeStroops: BigInt(plan.summary.totalFee),
      sleep: noSleep,
    });
    expect(report.complete).toBe(true);
    expect(report.sent).toHaveLength(3);
  });

  it("RS-03 a ceiling lower than the first transaction sends nothing", async () => {
    const chain = threeTx();
    const plan = await planFor(chain);
    const report = await runRestore({ rpc: chain.rpc, plan, mode: signMode(), maxTotalFeeStroops: 1n, sleep: noSleep });
    expect(report.sent).toEqual([]);
    expect(chain.sent).toHaveLength(0);
    expect(report.stoppedByFeeCeiling?.index).toBe(1);
  });

  it("RS-04 a second run after a stop sends only the batches that are still archived", async () => {
    const chain = threeTx();
    const plan = await planFor(chain);
    const ceiling = BigInt(plan.transactions[0]!.totalFee) + 1n;
    const first = await runRestore({ rpc: chain.rpc, plan, mode: signMode(), maxTotalFeeStroops: ceiling, sleep: noSleep });
    expect(first.sent.map((s) => s.index)).toEqual([1]);

    const second = await runRestore({ rpc: chain.rpc, plan, mode: signMode(), sleep: noSleep });
    expect(second.skipped).toEqual([{ index: 1, reason: "already-live" }]);
    expect(second.sent.map((s) => s.index)).toEqual([2, 3]);
    expect(second.complete).toBe(true);
    // No entry is sent twice across the two runs.
    const all = chain.sent.flatMap((s) => s.keys);
    expect(new Set(all).size).toBe(all.length);
  });

  it("RS-05 a second run after a full restore sends nothing", async () => {
    const chain = threeTx();
    const plan = await planFor(chain);
    await runRestore({ rpc: chain.rpc, plan, mode: signMode(), sleep: noSleep });
    const sentBefore = chain.sent.length;
    const again = await runRestore({ rpc: chain.rpc, plan, mode: signMode(), sleep: noSleep });
    expect(again.sent).toEqual([]);
    expect(again.skipped.map((s) => s.index)).toEqual([1, 2, 3]);
    expect(again.complete).toBe(true);
    expect(again.totalFee).toBe("0");
    expect(chain.sent).toHaveLength(sentBefore);
  });

  it("RS-06 stops when a transaction fails on the network and a second run continues", async () => {
    const chain = createChain({ archivedKeys: 450, failTransaction: 2 });
    const plan = await planFor(chain);
    const first = await runRestore({ rpc: chain.rpc, plan, mode: signMode(), sleep: noSleep });
    expect(first.sent.map((s) => s.index)).toEqual([1]);
    expect(first.failed).toMatchObject({ index: 2 });
    expect(first.failed?.hash).toBe(chain.sent[1]!.hash);
    expect(first.failed?.reason).toMatch(/failed on the network/);
    expect(first.complete).toBe(false);
    expect(chain.sent).toHaveLength(2);

    const second = await runRestore({ rpc: chain.rpc, plan, mode: signMode(), sleep: noSleep });
    expect(second.complete).toBe(true);
    expect(second.sent.map((s) => s.index)).toEqual([2, 3]);
  });

  it("RS-06 stops when the network refuses the transaction", async () => {
    const chain = createChain({ archivedKeys: 450, rejectTransaction: 1 });
    const plan = await planFor(chain);
    const report = await runRestore({ rpc: chain.rpc, plan, mode: signMode(), sleep: noSleep });
    expect(report.sent).toEqual([]);
    expect(report.failed).toMatchObject({ index: 1, reason: expect.stringMatching(/did not accept/) });
    expect(chain.sent).toHaveLength(1);
  });

  it("RS-06 reports an unknown result when no answer comes before the timeout", async () => {
    const chain = threeTx();
    const plan = await planFor(chain);
    const slow = { ...chain.rpc, getTransaction: async () => ({ status: "NOT_FOUND", latestLedger: 1 }) } as typeof chain.rpc;
    const report = await runRestore({
      rpc: slow,
      plan,
      mode: signMode(),
      waitTimeoutMs: 20,
      pollIntervalMs: 1,
      sleep: async () => new Promise((r) => setTimeout(r, 2)),
    });
    expect(report.failed?.reason).toMatch(/Run the same command again/);
    expect(report.sent).toEqual([]);
  });

  it("RS-07 --unsigned writes each transaction as XDR with its order and sequence, and signs and sends nothing", async () => {
    const chain = threeTx();
    const plan = await planFor(chain);
    const source = Keypair.random().publicKey();
    const report = await runRestore({ rpc: chain.rpc, plan, mode: { kind: "unsigned", sourcePublicKey: source } });
    expect(chain.sent).toHaveLength(0);
    expect(chain.calls).not.toContain("sendTransaction");
    expect(report.sent).toEqual([]);
    expect(report.source).toBe(source);
    expect(report.unsigned.map((u) => u.index)).toEqual([1, 2, 3]);
    expect(report.unsigned.map((u) => u.sequence)).toEqual(["101", "102", "103"]);
    for (const u of report.unsigned) {
      const tx = new Transaction(u.xdr, Networks.TESTNET);
      expect(tx.signatures).toHaveLength(0);
      expect(tx.source).toBe(source);
      expect(tx.sequence).toBe(u.sequence);
      expect(tx.operations[0]?.type).toBe("restoreFootprint");
    }
    expect(report.complete).toBe(true);
    // The fee ceiling also applies to the unsigned export.
    const capped = await runRestore({
      rpc: chain.rpc,
      plan,
      mode: { kind: "unsigned", sourcePublicKey: source },
      maxTotalFeeStroops: BigInt(plan.transactions[0]!.totalFee) + 1n,
    });
    expect(capped.unsigned).toHaveLength(1);
    expect(capped.stoppedByFeeCeiling?.index).toBe(2);
  });

  it("RS-08 rejects a plan for another network, with keys of another contract, or with a foreign code key", async () => {
    const chain = threeTx();
    const plan = await planFor(chain);
    const other = createChain({ archivedKeys: 2, contractSeed: 99 });

    const wrongNet = { ...plan, networkPassphrase: Networks.PUBLIC };
    await expect(runRestore({ rpc: chain.rpc, plan: wrongNet, mode: signMode() })).rejects.toThrow(/expected/);

    const foreign = structuredClone(plan);
    foreign.transactions[0]!.keys[0] = keyToBase64(other.dataKeys[0]!);
    await expect(runRestore({ rpc: chain.rpc, plan: foreign, mode: signMode(), sleep: noSleep })).rejects.toThrow(/another contract/);

    const otherCode = createChain({ archivedKeys: 1, contractSeed: 98 });
    const codeKey = xdr.LedgerKey.contractCode(new xdr.LedgerKeyContractCode({ hash: Buffer.alloc(32, 9) }));
    const swapped = structuredClone(plan);
    swapped.transactions[0]!.keys[0] = keyToBase64(codeKey);
    await expect(runRestore({ rpc: otherCode.rpc, plan: swapped, mode: signMode() })).rejects.toThrow();
    await expect(runRestore({ rpc: chain.rpc, plan: swapped, mode: signMode(), sleep: noSleep })).rejects.toThrow(/not the code of this contract/);
    // Nothing was sent by any of the rejected runs.
    expect(chain.sent).toHaveLength(0);
  });

  it("RS-09 counts the fee the network charged, not the simulated fee", async () => {
    const chain = createChain({ archivedKeys: 450, feeCharged: 1234 });
    const plan = await planFor(chain);
    const report = await runRestore({ rpc: chain.rpc, plan, mode: signMode(), sleep: noSleep });
    expect(report.sent.map((s) => s.feeCharged)).toEqual(["1234", "1234", "1234"]);
    expect(report.totalFee).toBe("3702");
  });

  it("RS-09 a charged fee well under the ceiling does not stop the run early", async () => {
    const chain = createChain({ archivedKeys: 450, feeCharged: 10 });
    const plan = await planFor(chain);
    // The ceiling covers the first transaction at its maximum and the other two at their charged fee.
    const ceiling = BigInt(plan.transactions[0]!.totalFee) + 200n;
    const report = await runRestore({ rpc: chain.rpc, plan, mode: signMode(), maxTotalFeeStroops: ceiling, sleep: noSleep });
    expect(report.sent).toHaveLength(3);
    expect(report.totalFee).toBe("30");
  });

  it("SG-01 signs every transaction with the key from the environment", async () => {
    const chain = threeTx();
    const plan = await planFor(chain);
    const kp = Keypair.fromSecret(secret);
    await runRestore({ rpc: chain.rpc, plan, mode: signMode(), sleep: noSleep });
    expect(chain.sent.every((s) => s.source === kp.publicKey())).toBe(true);
    expect(chain.sent.every((s) => s.signedBy?.[0] === kp.signatureHint().toString("hex"))).toBe(true);
  });

  it("SG-02 the report, the log lines and the errors never hold the secret", async () => {
    const lines: string[] = [];
    const chain = createChain({ archivedKeys: 450, failTransaction: 2 });
    const plan = await planFor(chain);
    const report = await runRestore({
      rpc: chain.rpc,
      plan,
      mode: signMode(),
      logger: { info: (m) => lines.push(m), warn: (m) => lines.push(m) },
      sleep: noSleep,
    });
    const text = JSON.stringify(report) + lines.join("\n");
    expect(text).not.toContain(secret);
    expect(text.length).toBeGreaterThan(50);
  });
});
