// Checks that run before anything is signed: the RPC is on the network the
// plan was made for, and every key still belongs to the plan's contract.
import { xdr } from "@stellar/stellar-sdk";
import { readInstance } from "./entry-state.js";
import { stroopsToXlm } from "./fees.js";
import { codeKeyFromInstance, keyBelongsToContract } from "./ledger-keys.js";
import type { Plan, RpcLike } from "./types.js";

export class WrongNetworkError extends Error {
  override name = "WrongNetworkError";
}

export async function checkPassphrase(server: Pick<RpcLike, "getNetwork">, expected: string): Promise<void> {
  const { passphrase } = await server.getNetwork();
  if (passphrase !== expected) {
    throw new WrongNetworkError(`the RPC is on "${passphrase}", expected "${expected}". Check --network and --rpc-url`);
  }
}

/** Largest inclusion fee a plan file may carry without an explicit --inclusion-fee, in stroops (0.1 XLM). */
export const MAX_PLAN_INCLUSION_FEE = 1_000_000n;

/**
 * A plan file can come from someone else, so it must not set a high bid on
 * its own. A value given on the command line replaces the plan value.
 */
export function checkPlanInclusionFees(plan: Plan, override?: string): void {
  if (override !== undefined) return;
  for (const t of plan.transactions) {
    if (BigInt(t.inclusionFee) > MAX_PLAN_INCLUSION_FEE) {
      throw new Error(
        `transaction ${t.index} of the plan bids an inclusion fee of ${stroopsToXlm(t.inclusionFee)} XLM, above ` +
          `${stroopsToXlm(MAX_PLAN_INCLUSION_FEE)} XLM. Pass --inclusion-fee <stroops> if you mean it`,
      );
    }
  }
}

/** Signing on mainnet needs a fee ceiling. The caller states the amount it accepts to spend. */
export function checkMainnetCeiling(plan: Plan, ceiling: bigint | undefined, signing: boolean): void {
  if (signing && plan.network === "mainnet" && ceiling === undefined) {
    throw new Error("signing on mainnet needs --max-total-fee <xlm>, the most this run may spend");
  }
}

export async function checkPlanNetwork(server: RpcLike, plan: Plan): Promise<void> {
  await checkPassphrase(server, plan.networkPassphrase);
}

/**
 * Returns a check for batch keys. Contract data keys must belong to the plan
 * contract. A contract code key must be the code the contract runs today, so
 * an edited plan cannot make the run pay for someone else's code.
 */
export async function planCodeKeyGuard(server: RpcLike, plan: Plan): Promise<(keys: xdr.LedgerKey[]) => void> {
  const instance = await readInstance(server, plan.contractId);
  const code = instance.data ? codeKeyFromInstance(instance.data)?.toXDR("base64") : undefined;
  return (keys) => {
    for (const k of keys) {
      if (k.switch().name === "contractCode") {
        if (k.toXDR("base64") !== code) {
          throw new Error("the plan holds a contract code key that is not the code of this contract")
        }
      } else if (!keyBelongsToContract(k, plan.contractId)) {
        throw new Error("the plan holds a key of another contract");
      }
    }
  };
}
