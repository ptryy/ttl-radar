import {
  Account,
  Address,
  Keypair,
  Networks,
  Operation,
  SorobanDataBuilder,
  TransactionBuilder,
  rpc,
  xdr,
} from "@stellar/stellar-sdk";
import { describe, expect, it } from "vitest";
import { buildRestoreTx, cloneAccount, simulateRestore } from "../src/restore-tx.js";

const contract = "CACMNZBRXBK4ZSP5ARZAIRFANQ3NRMQUJQQNNLFGEJ3FKQ2U5NFU2NL6";

function key(i: number): xdr.LedgerKey {
  return xdr.LedgerKey.contractData(
    new xdr.LedgerKeyContractData({
      contract: new Address(contract).toScAddress(),
      key: xdr.ScVal.scvU32(i),
      durability: xdr.ContractDataDurability.persistent(),
    }),
  );
}

const source = () => new Account(Keypair.random().publicKey(), "41");

function successSim(
  keys: xdr.LedgerKey[],
  fee: string,
  opts: { dataFee?: string; readOnly?: xdr.LedgerKey[] } = {},
): rpc.Api.SimulateTransactionSuccessResponse {
  const data = new SorobanDataBuilder()
    .setReadWrite(keys)
    .setReadOnly(opts.readOnly ?? [])
    .setResources(0, 3000, 2900)
    .setResourceFee(BigInt(opts.dataFee ?? fee))
    .build();
  return {
    _parsed: true,
    id: "1",
    latestLedger: 100,
    events: [],
    minResourceFee: fee,
    transactionData: new SorobanDataBuilder(data),
  } as rpc.Api.SimulateTransactionSuccessResponse;
}

describe("restore transaction", () => {
  it("RS-01 (building block) builds one RestoreFootprintOp with every key in the read write footprint", () => {
    const keys = [key(1), key(2), key(3)];
    const tx = buildRestoreTx({
      source: source(),
      keys,
      networkPassphrase: Networks.TESTNET,
      inclusionFee: "100",
    });
    expect(tx.operations).toHaveLength(1);
    expect(tx.operations[0]!.type).toBe("restoreFootprint");
    const footprint = tx.toEnvelope().v1().tx().ext().sorobanData().resources().footprint();
    expect(footprint.readOnly()).toHaveLength(0);
    expect(footprint.readWrite().map((k) => k.toXDR("base64"))).toEqual(
      keys.map((k) => k.toXDR("base64")),
    );
    expect(tx.sequence).toBe("42");
  });

  it("RS-01 (building block) rejects an empty batch and a bad fee", () => {
    const base = { source: source(), networkPassphrase: Networks.TESTNET };
    expect(() => buildRestoreTx({ ...base, keys: [], inclusionFee: "100" })).toThrow(/at least one key/);
    for (const fee of ["0", "-5", "1.5", "abc", ""]) {
      expect(() => buildRestoreTx({ ...base, keys: [key(1)], inclusionFee: fee })).toThrow(/inclusion fee/);
    }
  });

  it("cloneAccount leaves the original sequence alone", () => {
    const original = source();
    buildRestoreTx({
      source: cloneAccount(original),
      keys: [key(1)],
      networkPassphrase: Networks.TESTNET,
      inclusionFee: "100",
    });
    expect(original.sequenceNumber()).toBe("41");
  });

  it("PL-03 (building block) reads the resource fee and the footprint the RPC kept", async () => {
    const keys = [key(1), key(2)];
    const tx = buildRestoreTx({ source: source(), keys, networkPassphrase: Networks.TESTNET, inclusionFee: "100" });
    const server = { simulateTransaction: async () => successSim([keys[1]!], "5844") };
    const sim = await simulateRestore(server, tx, keys);
    expect(sim.ok).toBe(true);
    if (!sim.ok) return;
    expect(sim.resourceFee).toBe("5844");
    expect(sim.footprintKeys).toEqual([keys[1]!.toXDR("base64")]);
    expect(sim.writeBytes).toBe(2900);
    expect(sim.diskReadBytes).toBe(3000);
    // Assembled fee is the inclusion fee plus the resource fee.
    expect(sim.assembled.fee).toBe(String(100 + 5844));
  });

  it("PL-04 (building block) reports a simulation error and labels resource limits", async () => {
    const tx = buildRestoreTx({ source: source(), keys: [key(1)], networkPassphrase: Networks.TESTNET, inclusionFee: "100" });
    const fail = (error: string) => ({
      simulateTransaction: async () => ({ id: "1", latestLedger: 7, events: [], _parsed: true, error }) as rpc.Api.SimulateTransactionErrorResponse,
    });
    const a = await simulateRestore(fail("transaction write bytes exceed network limit"), tx, [key(1)]);
    expect(a).toMatchObject({ ok: false, resourceLimit: true, latestLedger: 7 });
    const b = await simulateRestore(fail("HostError: something else"), tx, [key(1)]);
    expect(b).toMatchObject({ ok: false, resourceLimit: false });
  });

  it("reports the fee the assembled transaction carries when the two RPC fee fields differ", async () => {
    const keys = [key(1)];
    const tx = buildRestoreTx({ source: source(), keys, networkPassphrase: Networks.TESTNET, inclusionFee: "100" });
    const server = { simulateTransaction: async () => successSim(keys, "5844", { dataFee: "7000" }) };
    const sim = await simulateRestore(server, tx, keys);
    expect(sim.ok && sim.resourceFee).toBe("7000");
    expect(sim.ok && sim.assembled.fee).toBe("7100");
  });

  it("rejects an RPC footprint with keys that were not requested", async () => {
    const keys = [key(1)];
    const tx = buildRestoreTx({ source: source(), keys, networkPassphrase: Networks.TESTNET, inclusionFee: "100" });
    for (const sim of [successSim([key(1), key(99)], "5844"), successSim(keys, "5844", { readOnly: [key(5)] })]) {
      const got = await simulateRestore({ simulateTransaction: async () => sim }, tx, keys);
      expect(got).toMatchObject({ ok: false, error: expect.stringMatching(/not requested/) });
    }
  });

  it("rejects an answer whose assembled fee is not the inclusion fee plus the resource fee", async () => {
    const keys = [key(1)];
    // The transaction already carries a resource fee of its own, which the assembly takes out of the inclusion fee.
    const own = new SorobanDataBuilder().setReadWrite(keys).setResourceFee(60n).build();
    const tx = new TransactionBuilder(source(), { fee: "100", networkPassphrase: Networks.TESTNET })
      .addOperation(Operation.restoreFootprint({}))
      .setSorobanData(own)
      .setTimeout(300)
      .build();
    const got = await simulateRestore({ simulateTransaction: async () => successSim(keys, "5844") }, tx, keys);
    expect(got).toMatchObject({ ok: false, error: expect.stringMatching(/not the inclusion fee plus/) });
  });

  it("rejects a simulated fee that does not fit the 32-bit fee field", async () => {
    const keys = [key(1)];
    const tx = buildRestoreTx({ source: source(), keys, networkPassphrase: Networks.TESTNET, inclusionFee: "100" });
    const got = await simulateRestore({ simulateTransaction: async () => successSim(keys, "4294967295") }, tx, keys);
    expect(got).toMatchObject({ ok: false, error: expect.stringMatching(/does not fit/) });
    expect(() => buildRestoreTx({ source: source(), keys, networkPassphrase: Networks.TESTNET, inclusionFee: "4294967296" })).toThrow(/inclusion fee/);
  });
});
