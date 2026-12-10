// Sends the transactions of an extend plan. Before each one it reads the state of its keys again, so
// a second run only pays for entries that still need the extension. There is no progress file:
// the network state is the only record.
import { Account, xdr } from "@stellar/stellar-sdk";
import { keysStillNeedingExtension } from "./extend-recheck.js";
import { buildExtendTx, simulateExtend } from "./extend-tx.js";
import type { ExtendPlan } from "./extend-types.js";
import { stroopsToXlm } from "./fees.js";
import { cloneAccount, checkInclusionFee } from "./restore-tx.js";
import { checkPassphrase } from "./restore-guards.js";
import type { SentTransaction } from "./restorer.js";
import type { Signer } from "./signer.js";
import { errorText, submitAndWait, type WaitOptions } from "./submit-and-wait.js";
import type { Logger, RpcLike } from "./types.js";

export interface RunExtendInput extends WaitOptions {
  rpc: RpcLike;
  plan: ExtendPlan;
  signer: Signer;
  /** Stop before the total fee would pass this many stroops. Required on mainnet. */
  maxTotalFeeStroops?: bigint;
  /** Inclusion fee in stroops for each transaction. Defaults to the plan value. */
  inclusionFee?: string;
  /** Seconds a transaction stays valid. Default 300. */
  timeoutSeconds?: number;
  logger?: Logger;
  sleep?: (ms: number) => Promise<void>;
}

export interface ExtendReport {
  network: ExtendPlan["network"];
  contractId: string;
  source: string;
  sent: SentTransaction[];
  skipped: Array<{ index: number; reason: "already-extended" }>;
  /** `countedFee` is what the ceiling counts so far: the fee charged, or on mainnet the maximum of each sent transaction. */
  stoppedByFeeCeiling?: { index: number; countedFee: string; nextMaxFee: string; maxTotalFee: string };
  failed?: { index: number; hash?: string; reason: string };
  /** Stroops charged by the network. */
  totalFee: string;
  complete: boolean;
}

const DEFAULT_TIMEOUT_SECONDS = 300;
const quietLogger: Logger = { info: () => {}, warn: () => {} };
const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export async function runExtend(input: RunExtendInput): Promise<ExtendReport> {
  const { rpc: server, plan, signer } = input;
  const log = input.logger ?? quietLogger;
  const sleep = input.sleep ?? defaultSleep;
  if (plan.network === "mainnet" && input.maxTotalFeeStroops === undefined) {
    throw new Error("signing on mainnet needs --max-total-fee <xlm>, the most this run may spend");
  }
  if (input.inclusionFee !== undefined) checkInclusionFee(input.inclusionFee);
  await checkPassphrase(server, plan.networkPassphrase);

  const loaded = await server.getAccount(signer.publicKey);
  const account = new Account(loaded.accountId(), loaded.sequenceNumber());
  const report: ExtendReport = {
    network: plan.network,
    contractId: plan.contractId,
    source: signer.publicKey,
    sent: [],
    skipped: [],
    totalFee: "0",
    complete: false,
  };
  // What the network charged, shown in the report.
  let spent = 0n;
  // What the ceiling counts. On mainnet each sent transaction counts at the most it could cost,
  // because the charged fee comes from the RPC, which is not trusted.
  let counted = 0n;
  const countMaximum = plan.network === "mainnet";

  log.info(
    `Signing for ${plan.contractId} on ${plan.network} from account ${signer.publicKey}: ` +
      `${plan.transactions.length} transactions, planned fee ${stroopsToXlm(plan.summary.totalFee)} XLM, ` +
      `ceiling ${input.maxTotalFeeStroops === undefined ? "none" : `${stroopsToXlm(input.maxTotalFeeStroops)} XLM`}`,
  );

  for (const planned of plan.transactions) {
    let inFlightHash: string | undefined;
    let sentMaxFee = 0n;
    try {
      const planKeys = planned.keys.map((k) => xdr.LedgerKey.fromXDR(k, "base64"));
      const remaining = await keysStillNeedingExtension(server, plan.networkPassphrase, planKeys, plan.target.nearTargetLedger);
      if (remaining.length === 0) {
        log.info(`transaction ${planned.index}: every entry is already extended, skipped`);
        report.skipped.push({ index: planned.index, reason: "already-extended" });
        continue;
      }
      const tx = buildExtendTx({
        source: cloneAccount(account),
        keys: remaining,
        extendTo: plan.target.ledgers,
        networkPassphrase: plan.networkPassphrase,
        inclusionFee: input.inclusionFee ?? planned.inclusionFee,
        timeoutSeconds: input.timeoutSeconds ?? DEFAULT_TIMEOUT_SECONDS,
      });
      const sim = await simulateExtend(server, tx, remaining);
      if (!sim.ok) {
        report.failed = { index: planned.index, reason: `simulation failed: ${sim.error}. If the limits changed, run --dry-run again` };
        break;
      }
      if (sim.footprintKeys.length === 0) {
        report.skipped.push({ index: planned.index, reason: "already-extended" });
        continue;
      }

      // The assembled fee is the most the network can charge for this transaction.
      const maxFee = BigInt(sim.assembled.fee);
      if (input.maxTotalFeeStroops !== undefined && counted + maxFee > input.maxTotalFeeStroops) {
        report.stoppedByFeeCeiling = {
          index: planned.index,
          countedFee: counted.toString(),
          nextMaxFee: maxFee.toString(),
          maxTotalFee: input.maxTotalFeeStroops.toString(),
        };
        log.warn(`transaction ${planned.index} could cost up to ${maxFee} stroops, which passes the fee ceiling. Stopped.`);
        break;
      }

      signer.sign(sim.assembled);
      sentMaxFee = maxFee;
      const outcome = await submitAndWait(server, sim.assembled, input, sleep, (hash) => {
        inFlightHash = hash;
        log.info(`transaction ${planned.index}: sending, hash ${hash}, waiting for the result`);
      });
      account.incrementSequenceNumber();
      const fee = outcome.feeCharged;
      if (fee !== undefined && (fee < 1n || fee > maxFee)) {
        // The RPC reported a fee the network cannot charge for this transaction, so assume the worst.
        spent += maxFee;
        counted += maxFee;
        report.failed = {
          index: planned.index,
          hash: outcome.hash,
          reason: `the RPC reported a fee of ${fee} stroops, which is not possible for a transaction that allowed at most ${maxFee}. Check the hash on an explorer`,
        };
        break;
      }
      if (fee !== undefined) spent += fee;
      counted += countMaximum || fee === undefined ? maxFee : fee;
      if (outcome.status !== "SUCCESS") {
        report.failed = { index: planned.index, hash: outcome.hash, reason: outcome.reason };
        break;
      }
      log.info(`transaction ${planned.index}: ${sim.footprintKeys.length} entries extended, ${outcome.hash}`);
      report.sent.push({
        index: planned.index,
        hash: outcome.hash,
        entries: sim.footprintKeys.length,
        feeCharged: (fee ?? 0n).toString(),
        ledger: outcome.ledger,
      });
    } catch (err) {
      // A thrown error after a send leaves the result unknown. Count the most it could cost and stop.
      counted += sentMaxFee;
      const reason = errorText(err);
      log.warn(`transaction ${planned.index} stopped: ${reason}`);
      report.failed = {
        index: planned.index,
        hash: inFlightHash,
        reason: inFlightHash
          ? `${reason}. The result of this transaction is unknown, check the hash on an explorer, then run the same command again`
          : reason,
      };
      break;
    }
  }

  report.totalFee = spent.toString();
  report.complete = report.failed === undefined && report.stoppedByFeeCeiling === undefined;
  return report;
}
