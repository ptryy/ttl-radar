#!/usr/bin/env node
/* global console, URL */
// Simulation only, nothing is signed or sent. Builds one ExtendFootprintTTLOp transaction that
// carries the first N keys of the extend-big testnet contract in the read only footprint, for
// several N, and prints what the RPC says about each. The results are recorded in docs/probes.md.
// Needs the core package installed (pnpm install). The source account only has to exist.
// Usage: node scripts/probe-extend-limits.mjs
import { createRequire } from "node:module";

const require = createRequire(new URL("../packages/core/package.json", import.meta.url));
const { Account, Operation, SorobanDataBuilder, TransactionBuilder, Networks, Address, rpc, xdr } =
  require("@stellar/stellar-sdk");

const RPC_URL = "https://soroban-testnet.stellar.org";
const CONTRACT_ID = "CCUKXV2E63U3LVREZWELPLT5QKBCYFCYOT4OAREFIA4RTJ66UUU7FOPF";
const SOURCE = "GBHBJH4MG6GPNVPZLB5AOLTDWGDOI3H7GDATDIMMCAWH3VXTLTR26MHQ";
const EXTEND_TO = 518_400;
const COUNTS = [400, 300, 200, 401];

function dataKey(n) {
  const scVal = xdr.ScVal.scvVec([xdr.ScVal.scvSymbol("Item"), xdr.ScVal.scvU32(n)]);
  return xdr.LedgerKey.contractData(
    new xdr.LedgerKeyContractData({
      contract: new Address(CONTRACT_ID).toScAddress(),
      key: scVal,
      durability: xdr.ContractDataDurability.persistent(),
    }),
  );
}

const server = new rpc.Server(RPC_URL);
const account = await server.getAccount(SOURCE);
for (const count of COUNTS) {
  const keys = Array.from({ length: count }, (_, n) => dataKey(n));
  const data = new SorobanDataBuilder().setReadOnly(keys).build();
  const tx = new TransactionBuilder(new Account(SOURCE, account.sequenceNumber()), {
    fee: "100",
    networkPassphrase: Networks.TESTNET,
  })
    .addOperation(Operation.extendFootprintTtl({ extendTo: EXTEND_TO }))
    .setSorobanData(data)
    .setTimeout(300)
    .build();
  const sim = await server.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(sim)) {
    console.log(JSON.stringify({ keys: count, ok: false, error: sim.error.slice(0, 300) }));
    continue;
  }
  const built = sim.transactionData.build();
  const res = built.resources();
  const footprint = res.footprint();
  console.log(
    JSON.stringify({
      keys: count,
      ok: true,
      diskReadBytes: res.diskReadBytes(),
      writeBytes: res.writeBytes(),
      readOnly: footprint.readOnly().length,
      readWrite: footprint.readWrite().length,
      instructions: res.instructions(),
      resourceFee: built.resourceFee().toString(),
      txBytes: tx.toEnvelope().toXDR().length,
    }),
  );
}
