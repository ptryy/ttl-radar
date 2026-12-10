// Builds and simulates one RestoreFootprintOp transaction per batch.
import {
  Account,
  Operation,
  SorobanDataBuilder,
  TransactionBuilder,
  rpc,
  xdr,
  type Transaction,
} from "@stellar/stellar-sdk";
import type { RpcLike } from "./types.js";

export interface BuildRestoreTxInput {
  /** Source account with the sequence number the transaction should use minus one. */
  source: Account;
  keys: xdr.LedgerKey[];
  networkPassphrase: string;
  /** Inclusion fee in stroops, as a decimal string. */
  inclusionFee: string;
  timeoutSeconds?: number;
}

export type RestoreSimulation =
  | {
      ok: true;
      /** Resource fee from the simulation, in stroops. */
      resourceFee: string;
      /** The transaction with the simulated footprint, resources and fee applied. */
      assembled: Transaction;
      /** Keys left in the read write footprint. The RPC drops keys that are already live. */
      footprintKeys: string[];
      diskReadBytes: number;
      writeBytes: number;
      latestLedger: number;
    }
  | { ok: false; error: string; resourceLimit: boolean; latestLedger?: number };

const DEFAULT_TIMEOUT_SECONDS = 300;
const STROOPS = /^[1-9][0-9]{0,9}$/;
// The transaction fee field is a 32-bit unsigned number.
export const MAX_TX_FEE = 4_294_967_295n;

/** Throws unless the inclusion fee is a positive whole number of stroops that fits the fee field. */
export function checkInclusionFee(fee: string): void {
  if (!STROOPS.test(fee) || BigInt(fee) > MAX_TX_FEE) {
    throw new Error(`inclusion fee must be a positive whole number of stroops, got "${fee}"`);
  }
}

export function buildRestoreTx(input: BuildRestoreTxInput): Transaction {
  if (input.keys.length === 0) {
    throw new Error("a restore transaction needs at least one key");
  }
  checkInclusionFee(input.inclusionFee);
  const sorobanData = new SorobanDataBuilder().setReadWrite(input.keys).build();
  return new TransactionBuilder(input.source, {
    fee: input.inclusionFee,
    networkPassphrase: input.networkPassphrase,
  })
    .addOperation(Operation.restoreFootprint({}))
    .setSorobanData(sorobanData)
    .setTimeout(input.timeoutSeconds ?? DEFAULT_TIMEOUT_SECONDS)
    .build();
}

/** Copy of an account that a TransactionBuilder can bump without touching the original. */
export function cloneAccount(account: Account): Account {
  return new Account(account.accountId(), account.sequenceNumber());
}

// Simulation errors that come from a network limit. Used only to label the
// error, the planner splits any batch whose simulation fails.
export const RESOURCE_ERROR = /limit|exceed|too (large|big|many)|resource|budget/i;

/**
 * Simulates a restore. The RPC is not trusted: its footprint must be a subset
 * of the requested keys with no read only entries, or the result is rejected.
 */
export async function simulateRestore(
  server: Pick<RpcLike, "simulateTransaction">,
  tx: Transaction,
  requested: xdr.LedgerKey[],
): Promise<RestoreSimulation> {
  const sim = await server.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(sim)) {
    return {
      ok: false,
      error: sim.error,
      resourceLimit: RESOURCE_ERROR.test(sim.error),
      latestLedger: sim.latestLedger,
    };
  }
  if (!rpc.Api.isSimulationSuccess(sim)) {
    return { ok: false, error: "simulation returned no result", resourceLimit: false };
  }
  const data = sim.transactionData.build();
  const resources = data.resources();
  const footprint = resources.footprint();
  const asked = new Set(requested.map((k) => k.toXDR("base64")));
  const footprintKeys = footprint.readWrite().map((k) => k.toXDR("base64"));
  if (footprint.readOnly().length > 0 || footprintKeys.some((k) => !asked.has(k))) {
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
  return {
    ok: true,
    resourceFee: resourceFee.toString(),
    assembled,
    footprintKeys,
    diskReadBytes: resources.diskReadBytes(),
    writeBytes: resources.writeBytes(),
    latestLedger: sim.latestLedger,
  };
}
