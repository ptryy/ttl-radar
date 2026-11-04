import { Networks } from "@stellar/stellar-sdk";
import { describe, expect, it } from "vitest";
import { sumStroops } from "../src/fees.js";
import { instanceKey, keyToBase64 } from "../src/ledger-keys.js";
import { validatePlan, planToJson } from "../src/plan-schema.js";
import { createPlan } from "../src/planner.js";
import { WrongNetworkError } from "../src/restore-guards.js";
import { createChain } from "./helpers/chain-rpc.js";

const plan = (chain: ReturnType<typeof createChain>, extra: Partial<Parameters<typeof createPlan>[0]> = {}) =>
  createPlan({
    rpc: chain.rpc,
    network: "testnet",
    contractId: chain.contractId,
    keys: [...chain.dataKeys, ...chain.liveDataKeys],
    keySource: "key-file",
    now: () => new Date("2026-11-04T00:00:00.000Z"),
    ...extra,
  });

describe("plan", () => {
  it("PL-01 lists live entries as skipped and packs only archived entries", async () => {
    const chain = createChain({ archivedKeys: 5, liveKeys: 3 });
    const result = await plan(chain);
    const planned = result.transactions.flatMap((t) => t.keys);
    // 5 data keys plus the contract code. The instance and the 3 data keys are live.
    expect(result.summary).toMatchObject({ archived: 6, live: 4, missing: 0, keysChecked: 10 });
    expect(planned).toHaveLength(6);
    for (const k of chain.dataKeys) expect(planned).toContain(keyToBase64(k));
    for (const k of chain.liveDataKeys) {
      expect(planned).not.toContain(keyToBase64(k));
      expect(result.skipped.live).toContain(keyToBase64(k));
    }
  });

  it("PL-01 reports a key the RPC does not know as missing, not as archived", async () => {
    const chain = createChain({ archivedKeys: 2 });
    const ghost = createChain({ archivedKeys: 1, contractSeed: 11 }).dataKeys[0]!;
    chain.fake.entries.delete(keyToBase64(ghost));
    const result = await plan(chain, { keys: [...chain.dataKeys] });
    expect(result.skipped.missing).toEqual([keyToBase64(ghost)]);
    expect(result.transactions.flatMap((t) => t.keys)).not.toContain(keyToBase64(ghost));
  });

  it("PL-02 returns the network, contract, limits, lower bound, transactions with fee and the total fee", async () => {
    const chain = createChain({ archivedKeys: 450 });
    const result = await plan(chain);
    expect(result).toMatchObject({
      version: 1,
      network: "testnet",
      networkPassphrase: Networks.TESTNET,
      contractId: chain.contractId,
      createdAt: "2026-11-04T00:00:00.000Z",
      keySource: "key-file",
    });
    expect(result.limits.txMaxWriteLedgerEntries).toBeGreaterThan(0);
    // 450 data keys plus the contract code, 200 entries a transaction.
    expect(result.summary).toMatchObject({ lowerBound: 3, transactions: 3, provenMinimal: true, archived: 451 });
    for (const t of result.transactions) {
      expect(t.entries).toBe(t.keys.length);
      expect(BigInt(t.totalFee)).toBe(BigInt(t.resourceFee) + BigInt(t.inclusionFee));
    }
    expect(result.summary.totalFee).toBe(sumStroops(result.transactions.map((t) => t.totalFee)).toString());
    // The plan is valid plan JSON and survives a round trip.
    expect(validatePlan(JSON.parse(planToJson(result)))).toEqual(result);
  });

  it("PL-03 simulates every batch and records the resource fee the RPC gave", async () => {
    const chain = createChain({ archivedKeys: 450, baseFee: 3000, perKeyFee: 10 });
    const result = await plan(chain);
    expect(chain.simulated).toHaveLength(result.transactions.length);
    for (const t of result.transactions) {
      expect(t.resourceFee).toBe(String(3000 + 10 * t.entries));
      expect(t.inclusionFee).toBe("100");
    }
  });

  it("PL-04 splits a batch the simulation rejects for resources and simulates the halves", async () => {
    const chain = createChain({ archivedKeys: 40, simulateKeyLimit: 12 });
    const result = await plan(chain);
    const sizes = result.transactions.map((t) => t.entries);
    expect(Math.max(...sizes)).toBeLessThanOrEqual(12);
    expect(sizes.reduce((a, b) => a + b, 0)).toBe(41);
    expect(result.summary.transactions).toBeGreaterThan(result.summary.lowerBound);
    expect(result.summary.provenMinimal).toBe(false);
    expect(result.transactions.map((t) => t.index)).toEqual(sizes.map((_, i) => i + 1));
  });

  it("PL-04 stops with the entry named when one entry alone is rejected", async () => {
    const chain = createChain({ archivedKeys: 2, simulateKeyLimit: 0 });
    await expect(plan(chain)).rejects.toThrow(/simulation rejected the entry/);
  });

  it("PL-05 signs and sends nothing, and never loads an account", async () => {
    const chain = createChain({ archivedKeys: 10 });
    await plan(chain);
    expect(chain.sent).toHaveLength(0);
    expect(chain.calls).not.toContain("sendTransaction");
    expect(chain.calls).not.toContain("getTransaction");
    expect(chain.calls).not.toContain("getAccount");
    expect(chain.calls).toContain("simulateTransaction");
  });

  it("PL-06 stops before any read when the RPC is on another network", async () => {
    const chain = createChain({ archivedKeys: 3, passphrase: Networks.PUBLIC });
    await expect(plan(chain)).rejects.toBeInstanceOf(WrongNetworkError);
    expect(chain.calls).toEqual(["getNetwork"]);
  });

  it("PL-07 gives a plan with 0 transactions when nothing is archived", async () => {
    const chain = createChain({ archivedKeys: 0, liveKeys: 4 });
    // Move the contract code to live as well.
    const all = [...chain.fake.entries.keys()];
    for (const k of all) {
      const e = chain.fake.entries.get(k);
      if (e && e.liveUntil === 0) e.liveUntil = 9_999_999;
    }
    const result = await plan(chain);
    expect(result.transactions).toEqual([]);
    expect(result.summary).toMatchObject({ transactions: 0, archived: 0, totalFee: "0", lowerBound: 0 });
    expect(chain.simulated).toHaveLength(0);
  });

  it("stops with a clear error when the contract does not exist", async () => {
    const chain = createChain({ archivedKeys: 1 });
    chain.fake.entries.delete(keyToBase64(instanceKey(chain.contractId)));
    await expect(plan(chain)).rejects.toThrow(/was not found on testnet/);
  });
});
