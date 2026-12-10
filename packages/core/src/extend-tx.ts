// Builds and simulates one ExtendFootprintTTLOp transaction per batch.
import { Operation, SorobanDataBuilder, TransactionBuilder, rpc, xdr, type Account, type Transaction } from "@stellar/stellar-sdk";
import { MAX_TX_FEE, RESOURCE_ERROR, checkInclusionFee } from "./restore-tx.js";
import type { RpcLike } from "./types.js";

export interface BuildExtendTxInput {
  /** Source account with the sequence number the transaction should use minus one. */
  source: Account;
  keys: xdr.LedgerKey[];
  /** Ledgers from the ledger the transaction runs in until the entries should expire. */
  extendTo: number;
  networkPassphrase: string;
  /** Inclusion fee in stroops, as a decimal string. */
  inclusionFee: string;
  timeoutSeconds?: number;
}

export type ExtendSimulation =
  | {
      ok: true;
      /** Resource fee from the simulation, in stroops. */
      resourceFee: string;
      /** The transaction with the simulated footprint, resources and fee applied. */
      assembled: Transaction;
      /** Keys the RPC kept in the read only footprint. */
      footprintKeys: string[];
      latestLedger: number;
    }
  | { ok: false; error: string; resourceLimit: boolean; latestLedger?: number };

const DEFAULT_TIMEOUT_SECONDS = 300;

export function buildExtendTx(input: BuildExtendTxInput): Transaction {
  if (input.keys.length === 0) throw new Error("an extend transaction needs at least one key");
  if (!Number.isSafeInteger(input.extendTo) || input.extendTo < 1) {
    throw new Error(`extendTo must be a positive whole number of ledgers, got ${String(input.extendTo)}`);
  }
  checkInclusionFee(input.inclusionFee);
  // The entries are only read: an extension rewrites no data, so the read write footprint stays empty.
  const sorobanData = new SorobanDataBuilder().setReadOnly(input.keys).build();
  return new TransactionBuilder(input.source, {
    fee: input.inclusionFee,
    networkPassphrase: input.networkPassphrase,
  })
    .addOperation(Operation.extendFootprintTtl({ extendTo: input.extendTo }))
    .setSorobanData(sorobanData)
    .setTimeout(input.timeoutSeconds ?? DEFAULT_TIMEOUT_SECONDS)
    .build();
}

/**
 * Simulates an extension. The RPC is not trusted: its read only footprint must be a subset of the
 * requested keys and its read write footprint must be empty, or the result is rejected.
 */
export async function simulateExtend(
  server: Pick<RpcLike, "simulateTransaction">,
  tx: Transaction,
  requested: xdr.LedgerKey[],
): Promise<ExtendSimulation> {
  const sim = await server.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(sim)) {
    return { ok: false, error: sim.error, resourceLimit: RESOURCE_ERROR.test(sim.error), latestLedger: sim.latestLedger };
  }
  if (!rpc.Api.isSimulationSuccess(sim)) {
    return { ok: false, error: "simulation returned no result", resourceLimit: false };
  }
  const data = sim.transactionData.build();
  const footprint = data.resources().footprint();
  const asked = new Set(requested.map((k) => k.toXDR("base64")));
  const footprintKeys = footprint.readOnly().map((k) => k.toXDR("base64"));
  if (footprint.readWrite().length > 0 || footprintKeys.some((k) => !asked.has(k))) {
    return { ok: false, error: "the RPC returned a footprint with keys that were not requested", resourceLimit: false };
  }
  // assembleTransaction adds the resource fee from transactionData and ignores minResourceFee (checked in
  // stellar-sdk 16.4.1). The check after assembling keeps the reported fee equal to the fee that is sent.
  const resourceFee = data.resourceFee().toBigInt();
  if (resourceFee < 0n || resourceFee + BigInt(tx.fee) > MAX_TX_FEE) {
    return { ok: false, error: `the simulated fee ${resourceFee} does not fit in one transaction`, resourceLimit: false };
  }
  const assembled = rpc.assembleTransaction(tx, sim).build();
  if (BigInt(assembled.fee) !== BigInt(tx.fee) + resourceFee) {
    return { ok: false, error: "the assembled transaction fee is not the inclusion fee plus the simulated resource fee", resourceLimit: false };
  }
  return { ok: true, resourceFee: resourceFee.toString(), assembled, footprintKeys, latestLedger: sim.latestLedger };
}
