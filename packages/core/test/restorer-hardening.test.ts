import { Keypair, Networks, xdr } from "@stellar/stellar-sdk";
import { describe, expect, it } from "vitest";
import { keyToBase64 } from "../src/ledger-keys.js";
import { createPlan } from "../src/planner.js";
import { runRestore, type RestoreMode } from "../src/restorer.js";
import { loadSigner } from "../src/signer.js";
import { validatePlan } from "../src/plan-schema.js";
import type { NetworkName, Plan, RpcLike } from "../src/types.js";
import { createChain, type Chain } from "./helpers/chain-rpc.js";

const noSleep = async () => {};
const signMode = (): RestoreMode => ({ kind: "sign", signer: loadSigner({ env: { TTL_RADAR_SECRET: Keypair.random().secret() } }) });

async function planFor(chain: Chain, network: NetworkName = "testnet"): Promise<Plan> {
  return createPlan({ rpc: chain.rpc, network, contractId: chain.contractId, keys: chain.dataKeys, keySource: "key-file" });
}

const mainnetChain = (archivedKeys = 450) => createChain({ archivedKeys, passphrase: Networks.PUBLIC });

/** An RPC that reports this fee for every transaction it confirms, whatever the network charged. */
function lyingAboutFee(chain: Chain, fee: bigint): RpcLike {
  return {
    ...chain.rpc,
    async getTransaction(hash: string) {
      const got = (await chain.rpc.getTransaction(hash)) as unknown as { resultXdr: xdr.TransactionResult };
      const lie = new xdr.TransactionResult({
        feeCharged: xdr.Int64.fromString(fee.toString()),
        result: xdr.TransactionResultResult.txSuccess([]),
        ext: new xdr.TransactionResultExt(0),
      });
      return { ...got, resultXdr: lie } as never;
    },
  } as RpcLike;
}

describe("fee ceiling against an RPC that cannot be trusted", () => {
  const ceiling = (plan: Plan) => BigInt(plan.transactions[0]!.totalFee) + BigInt(plan.transactions[1]!.totalFee) + 1n;

  for (const [name, fee] of [
    ["zero", 0n],
    ["negative", -100_000_000n],
    ["above what the transaction allowed", 5_000_000n],
  ] as const) {
    it(`RS-03 a reported fee that is ${name} stops the run after that transaction and counts the worst case`, async () => {
      const chain = createChain({ archivedKeys: 450 });
      const plan = await planFor(chain);
      const report = await runRestore({
        rpc: lyingAboutFee(chain, fee),
        plan,
        mode: signMode(),
        maxTotalFeeStroops: ceiling(plan),
        sleep: noSleep,
      });
      expect(chain.sent).toHaveLength(1);
      expect(report.failed).toMatchObject({ index: 1, hash: chain.sent[0]!.hash, reason: expect.stringMatching(/not possible/) });
      expect(BigInt(report.totalFee)).toBeGreaterThan(0n);
      expect(report.complete).toBe(false);
    });
  }

  it("RS-03 on mainnet a low reported fee still counts the maximum, so the ceiling holds", async () => {
    const chain = mainnetChain();
    const plan = await planFor(chain, "mainnet");
    const report = await runRestore({
      rpc: lyingAboutFee(chain, 1n),
      plan,
      mode: signMode(),
      maxTotalFeeStroops: ceiling(plan),
      sleep: noSleep,
    });
    expect(chain.sent).toHaveLength(2);
    expect(report.stoppedByFeeCeiling).toMatchObject({ index: 3 });
    // The report shows what the RPC said was charged.
    expect(report.sent.map((s) => s.feeCharged)).toEqual(["1", "1"]);
  });
});

describe("mainnet and plan file limits", () => {
  it("RS-03 signing a mainnet plan without a fee ceiling is refused before anything is sent", async () => {
    const chain = mainnetChain();
    const plan = await planFor(chain, "mainnet");
    chain.calls.length = 0;
    await expect(runRestore({ rpc: chain.rpc, plan, mode: signMode(), sleep: noSleep })).rejects.toThrow(/--max-total-fee/);
    expect(chain.sent).toHaveLength(0);
    expect(chain.calls).toEqual([]);
  });

  it("RS-03 exporting a mainnet plan unsigned needs no ceiling", async () => {
    const chain = mainnetChain(5);
    const plan = await planFor(chain, "mainnet");
    const report = await runRestore({ rpc: chain.rpc, plan, mode: { kind: "unsigned", sourcePublicKey: Keypair.random().publicKey() } });
    expect(report.unsigned).toHaveLength(1);
  });

  it("RS-08 a plan with a high inclusion fee is refused unless the fee is given again on the command line", async () => {
    const chain = createChain({ archivedKeys: 450 });
    const plan = await planFor(chain);
    const edited = structuredClone(plan);
    for (const t of edited.transactions) {
      t.inclusionFee = "4294000000";
      t.totalFee = (BigInt(t.resourceFee) + 4294000000n).toString();
    }
    await expect(runRestore({ rpc: chain.rpc, plan: edited, mode: signMode(), sleep: noSleep })).rejects.toThrow(/inclusion fee/);
    expect(chain.sent).toHaveLength(0);

    const ok = await runRestore({ rpc: chain.rpc, plan: edited, mode: signMode(), inclusionFee: "100", sleep: noSleep });
    expect(ok.complete).toBe(true);
  });

  it("RS-08 states the network, contract, source, count and ceiling before the first signature", async () => {
    const chain = createChain({ archivedKeys: 450 });
    const plan = await planFor(chain);
    const mode = signMode();
    const lines: string[] = [];
    let sentWhenFirstLogged = -1;
    await runRestore({
      rpc: chain.rpc,
      plan,
      mode,
      maxTotalFeeStroops: 10_000_000n,
      sleep: noSleep,
      logger: {
        info: (m) => {
          if (sentWhenFirstLogged < 0) sentWhenFirstLogged = chain.sent.length;
          lines.push(m);
        },
        warn: (m) => lines.push(m),
      },
    });
    expect(sentWhenFirstLogged).toBe(0);
    const first = lines[0]!;
    expect(first).toContain("testnet");
    expect(first).toContain(plan.contractId);
    expect(first).toContain((mode as { signer: { publicKey: string } }).signer.publicKey);
    expect(first).toContain("3 transactions");
    expect(first).toContain("ceiling 1.0000000 XLM");
  });

  it("RS-08 a bad key in the last transaction is refused before the first send", async () => {
    const chain = createChain({ archivedKeys: 450 });
    const other = createChain({ archivedKeys: 2, contractSeed: 99 });
    const plan = await planFor(chain);
    const edited = structuredClone(plan);
    edited.transactions[2]!.keys[0] = keyToBase64(other.dataKeys[0]!);
    await expect(runRestore({ rpc: chain.rpc, plan: edited, mode: signMode(), sleep: noSleep })).rejects.toThrow(/another contract/);
    expect(chain.sent).toHaveLength(0);
  });

  it("RS-08 refuses a simulation that asks for more bytes than the limits in the plan", async () => {
    const chain = createChain({ archivedKeys: 450 });
    const plan = await planFor(chain);
    const edited = { ...plan, limits: { ...plan.limits, txMaxWriteBytes: 100 } };
    const report = await runRestore({ rpc: chain.rpc, plan: edited, mode: signMode(), sleep: noSleep });
    expect(chain.sent).toHaveLength(0);
    expect(report.failed).toMatchObject({ index: 1, reason: expect.stringMatching(/Make a new plan/) });
  });
});

describe("RPC errors during a run", () => {
  it("RS-06 a thrown error while waiting does not lose the hash and the run still succeeds", async () => {
    const chain = createChain({ archivedKeys: 5 });
    const plan = await planFor(chain);
    let thrown = 0;
    const flaky = {
      ...chain.rpc,
      async getTransaction(hash: string) {
        thrown += 1;
        if (thrown <= 2) throw new Error("429 Too Many Requests");
        return chain.rpc.getTransaction(hash);
      },
    } as RpcLike;
    const lines: string[] = [];
    const report = await runRestore({
      rpc: flaky,
      plan,
      mode: signMode(),
      sleep: noSleep,
      logger: { info: (m) => lines.push(m), warn: (m) => lines.push(m) },
    });
    expect(thrown).toBe(3);
    expect(report.complete).toBe(true);
    expect(report.sent[0]!.hash).toBe(chain.sent[0]!.hash);
    expect(lines.some((l) => l.includes(chain.sent[0]!.hash) && /sending/.test(l))).toBe(true);
  });

  it("RS-06 a send call that throws gives a report with the hash, and counts the worst case", async () => {
    const chain = createChain({ archivedKeys: 450 });
    const plan = await planFor(chain);
    const broken = {
      ...chain.rpc,
      async sendTransaction(tx: Parameters<RpcLike["sendTransaction"]>[0]) {
        await chain.rpc.sendTransaction(tx);
        throw new Error("socket hang up");
      },
    } as RpcLike;
    const report = await runRestore({ rpc: broken, plan, mode: signMode(), maxTotalFeeStroops: 10_000_000n, sleep: noSleep });
    expect(chain.sent).toHaveLength(1);
    expect(report.failed).toMatchObject({ index: 1, hash: chain.sent[0]!.hash, reason: expect.stringMatching(/result of this transaction is unknown/) });
    expect(report.complete).toBe(false);
  });

  it("RS-06 an error in a later state read keeps the transactions already sent in the report", async () => {
    const chain = createChain({ archivedKeys: 450 });
    const plan = await planFor(chain);
    let reads = 0;
    const flaky = {
      ...chain.rpc,
      async getLedgerEntries(...args: Parameters<RpcLike["getLedgerEntries"]>) {
        reads += 1;
        if (reads > 3) throw new Error("503 Service Unavailable");
        return chain.rpc.getLedgerEntries(...args);
      },
    } as RpcLike;
    const report = await runRestore({ rpc: flaky, plan, mode: signMode(), sleep: noSleep });
    expect(report.sent.length).toBeGreaterThan(0);
    expect(report.failed?.reason).toMatch(/503/);
    expect(report.failed?.hash).toBeUndefined();
    expect(report.totalFee).not.toBe("0");
  });
});

describe("exported transactions", () => {
  const source = () => ({ kind: "unsigned" as const, sourcePublicKey: Keypair.random().publicKey() });

  it("RS-07 an export stays valid for an hour by default and says when it expires", async () => {
    const chain = createChain({ archivedKeys: 450 });
    const plan = await planFor(chain);
    const before = Date.now();
    const report = await runRestore({ rpc: chain.rpc, plan, mode: source() });
    for (const u of report.unsigned) {
      const expires = Date.parse(u.expiresAt!);
      expect(expires - before).toBeGreaterThan(3500_000);
      expect(expires - before).toBeLessThan(3700_000);
    }
  });

  it("RS-07 a custom timeout applies to signed and unsigned transactions", async () => {
    const chain = createChain({ archivedKeys: 5 });
    const plan = await planFor(chain);
    const before = Date.now();
    const report = await runRestore({ rpc: chain.rpc, plan, mode: source(), timeoutSeconds: 600 });
    const expires = Date.parse(report.unsigned[0]!.expiresAt!);
    expect(expires - before).toBeGreaterThan(590_000);
    expect(expires - before).toBeLessThan(700_000);
  });
});

describe("plan with entries that turn live during the simulation", () => {
  it("PL-01 counts a dropped key as live, so the written plan passes validation", async () => {
    const chain = createChain({ archivedKeys: 5 });
    const turning = chain.dataKeys[0]!;
    const racing = {
      ...chain.rpc,
      async simulateTransaction(tx: Parameters<RpcLike["simulateTransaction"]>[0]) {
        chain.restoreOutOfBand([turning]);
        return chain.rpc.simulateTransaction(tx);
      },
    } as RpcLike;
    const baseline = (await planFor(createChain({ archivedKeys: 5 }))).summary.live;
    const plan = await createPlan({ rpc: racing, network: "testnet", contractId: chain.contractId, keys: chain.dataKeys, keySource: "key-file" });
    expect(plan.skipped.live).toContain(keyToBase64(turning));
    expect(plan.summary.live).toBe(baseline + 1);
    expect(plan.summary.archived + plan.summary.live + plan.summary.missing).toBe(plan.summary.keysChecked);
    expect(() => validatePlan(JSON.parse(JSON.stringify(plan)))).not.toThrow();
  });
});
