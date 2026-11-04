// Executes a plan. Before each transaction it reads the state of the batch
// keys again, so a second run only pays for entries that are still archived.
// There is no progress file: the network state is the only record.
import { Account, rpc, xdr, type Transaction } from "@stellar/stellar-sdk";
import { readEntryStates } from "./entry-state.js";
import { stroopsToXlm } from "./fees.js";
import { checkMainnetCeiling, checkPlanInclusionFees, checkPlanNetwork, planCodeKeyGuard } from "./restore-guards.js";
import { buildRestoreTx, cloneAccount, simulateRestore } from "./restore-tx.js";
import type { Signer } from "./signer.js";
import type { Logger, Plan, RpcLike } from "./types.js";

export type RestoreMode =
  | { kind: "sign"; signer: Signer }
  | { kind: "unsigned"; sourcePublicKey: string };

export interface RunRestoreInput {
  rpc: RpcLike;
  plan: Plan;
  mode: RestoreMode;
  /** Stop before the total fee would pass this many stroops. */
  maxTotalFeeStroops?: bigint;
  /** Inclusion fee in stroops for each transaction. Defaults to the plan value. */
  inclusionFee?: string;
  /** Seconds a transaction stays valid. Default 300 when sending, 3600 when exporting unsigned. */
  timeoutSeconds?: number;
  logger?: Logger;
  waitTimeoutMs?: number;
  pollIntervalMs?: number;
  sleep?: (ms: number) => Promise<void>;
}

export interface SentTransaction {
  index: number;
  hash: string;
  entries: number;
  feeCharged: string;
  ledger?: number;
}

export interface UnsignedTransaction {
  index: number;
  sequence: string;
  entries: number;
  maxFee: string;
  /** Time after which the network refuses this transaction, ISO 8601. */
  expiresAt?: string;
  xdr: string;
}

export interface RestoreReport {
  network: Plan["network"];
  contractId: string;
  source: string;
  sent: SentTransaction[];
  skipped: Array<{ index: number; reason: "already-live" }>;
  unsigned: UnsignedTransaction[];
  stoppedByFeeCeiling?: { index: number; spent: string; nextMaxFee: string; maxTotalFee: string };
  failed?: { index: number; hash?: string; reason: string };
  /** Stroops charged by the network, or in unsigned mode the sum of the maximum fees. */
  totalFee: string;
  complete: boolean;
}

const DEFAULT_SIGNED_TIMEOUT_SECONDS = 300;
const DEFAULT_UNSIGNED_TIMEOUT_SECONDS = 3600;

const quietLogger: Logger = { info: () => {}, warn: () => {} };
const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export async function runRestore(input: RunRestoreInput): Promise<RestoreReport> {
  const { rpc: server, plan, mode } = input;
  const log = input.logger ?? quietLogger;
  const sleep = input.sleep ?? defaultSleep;
  checkMainnetCeiling(plan, input.maxTotalFeeStroops, mode.kind === "sign");
  checkPlanInclusionFees(plan, input.inclusionFee);
  await checkPlanNetwork(server, plan);
  const guardKeys = await planCodeKeyGuard(server, plan);
  // Every batch is checked before the first send, so an edited plan is refused before it costs anything.
  const planKeys = plan.transactions.map((t) => t.keys.map((k) => xdr.LedgerKey.fromXDR(k, "base64")));
  for (const keys of planKeys) guardKeys(keys);

  const sourceId = mode.kind === "sign" ? mode.signer.publicKey : mode.sourcePublicKey;
  const loaded = await server.getAccount(sourceId);
  const account = new Account(loaded.accountId(), loaded.sequenceNumber());

  const report: RestoreReport = {
    network: plan.network,
    contractId: plan.contractId,
    source: sourceId,
    sent: [],
    skipped: [],
    unsigned: [],
    totalFee: "0",
    complete: false,
  };
  // What the network charged, shown in the report.
  let spent = 0n;
  // What the ceiling counts. On mainnet each sent transaction counts at the most it could cost,
  // because the charged fee comes from the RPC, which is not trusted.
  let counted = 0n;
  const countMaximum = plan.network === "mainnet";
  const timeoutSeconds = input.timeoutSeconds ?? (mode.kind === "unsigned" ? DEFAULT_UNSIGNED_TIMEOUT_SECONDS : DEFAULT_SIGNED_TIMEOUT_SECONDS);

  log.info(
    `${mode.kind === "sign" ? "Signing" : "Exporting"} for ${plan.contractId} on ${plan.network} from account ${sourceId}: ` +
      `${plan.transactions.length} transactions, planned fee ${stroopsToXlm(plan.summary.totalFee)} XLM, ` +
      `ceiling ${input.maxTotalFeeStroops === undefined ? "none" : `${stroopsToXlm(input.maxTotalFeeStroops)} XLM`}`,
  );

  for (const [position, planned] of plan.transactions.entries()) {
    const keys = planKeys[position] as xdr.LedgerKey[];
    let inFlightHash: string | undefined;
    let sentMaxFee = 0n;
    try {
      const { states } = await readEntryStates(server, keys);
      const archived = new Set(states.filter((s) => s.status === "archived").map((s) => s.key));
      const remaining = keys.filter((k) => archived.has(k.toXDR("base64")));
      if (remaining.length === 0) {
        log.info(`transaction ${planned.index}: every entry is already live, skipped`);
        report.skipped.push({ index: planned.index, reason: "already-live" });
        continue;
      }

      const tx = buildRestoreTx({
        source: cloneAccount(account),
        keys: remaining,
        networkPassphrase: plan.networkPassphrase,
        inclusionFee: input.inclusionFee ?? planned.inclusionFee,
        timeoutSeconds,
      });
      const sim = await simulateRestore(server, tx, remaining);
      if (!sim.ok) {
        report.failed = { index: planned.index, reason: `simulation failed: ${sim.error}. If the limits changed, make a new plan` };
        break;
      }
      if (sim.footprintKeys.length === 0) {
        report.skipped.push({ index: planned.index, reason: "already-live" });
        continue;
      }
      if (sim.diskReadBytes > plan.limits.txMaxDiskReadBytes || sim.writeBytes > plan.limits.txMaxWriteBytes) {
        report.failed = {
          index: planned.index,
          reason: "the simulation asks for more disk reads or writes than the network limit in the plan. Make a new plan",
        };
        break;
      }
      if (BigInt(sim.resourceFee) > 2n * BigInt(planned.resourceFee)) {
        log.warn(
          `transaction ${planned.index}: the simulated resource fee ${stroopsToXlm(sim.resourceFee)} XLM is more than twice the planned ` +
            `${stroopsToXlm(planned.resourceFee)} XLM`,
        );
      }

      // The assembled fee is the most the network can charge for this transaction.
      const maxFee = BigInt(sim.assembled.fee);
      if (input.maxTotalFeeStroops !== undefined && counted + maxFee > input.maxTotalFeeStroops) {
        report.stoppedByFeeCeiling = {
          index: planned.index,
          spent: counted.toString(),
          nextMaxFee: maxFee.toString(),
          maxTotalFee: input.maxTotalFeeStroops.toString(),
        };
        log.warn(`transaction ${planned.index} could cost up to ${maxFee} stroops, which passes the fee ceiling. Stopped.`);
        break;
      }

      if (mode.kind === "unsigned") {
        const maxTime = Number(sim.assembled.timeBounds?.maxTime ?? 0);
        report.unsigned.push({
          index: planned.index,
          sequence: sim.assembled.sequence,
          entries: sim.footprintKeys.length,
          maxFee: maxFee.toString(),
          expiresAt: maxTime > 0 ? new Date(maxTime * 1000).toISOString() : undefined,
          xdr: sim.assembled.toXDR(),
        });
        account.incrementSequenceNumber();
        spent += maxFee;
        counted += maxFee;
        continue;
      }

      mode.signer.sign(sim.assembled);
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
      log.info(`transaction ${planned.index}: ${sim.footprintKeys.length} entries restored, ${outcome.hash}`);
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

function errorText(err: unknown): string {
  return err instanceof Error && err.message ? err.message : "unknown error";
}

interface SubmitOutcome {
  status: "SUCCESS" | "FAILED" | "UNKNOWN" | "REJECTED";
  hash: string;
  reason: string;
  feeCharged?: bigint;
  ledger?: number;
}

async function submitAndWait(
  server: RpcLike,
  tx: Transaction,
  input: RunRestoreInput,
  sleep: (ms: number) => Promise<void>,
  onHash: (hash: string) => void,
): Promise<SubmitOutcome> {
  const hash = tx.hash().toString("hex");
  // The hash is known before the send, so it is reported even if the send call throws.
  onHash(hash);
  const sent = await server.sendTransaction(tx);
  if (sent.status === "ERROR" || sent.status === "TRY_AGAIN_LATER") {
    const code = sent.errorResult?.result().switch().name ?? sent.status;
    return { status: "REJECTED", hash, reason: `the network did not accept the transaction (${code})` };
  }
  const deadline = Date.now() + (input.waitTimeoutMs ?? 90_000);
  while (Date.now() < deadline) {
    let got: rpc.Api.GetTransactionResponse;
    try {
      got = await server.getTransaction(hash);
    } catch {
      // A rate limit or a dropped connection must not lose the hash. Ask again until the deadline.
      await sleep(input.pollIntervalMs ?? 2_000);
      continue;
    }
    if (got.status === rpc.Api.GetTransactionStatus.SUCCESS) {
      return { status: "SUCCESS", hash, reason: "", feeCharged: feeOf(got), ledger: got.ledger };
    }
    if (got.status === rpc.Api.GetTransactionStatus.FAILED) {
      const code = got.resultXdr.result().switch().name;
      return { status: "FAILED", hash, reason: `the transaction failed on the network (${code})`, feeCharged: feeOf(got), ledger: got.ledger };
    }
    await sleep(input.pollIntervalMs ?? 2_000);
  }
  return {
    status: "UNKNOWN",
    hash,
    reason: "no result before the timeout. Run the same command again: it reads the entry state first and does not pay twice",
  };
}

function feeOf(got: rpc.Api.GetSuccessfulTransactionResponse | rpc.Api.GetFailedTransactionResponse): bigint {
  return BigInt(got.resultXdr.feeCharged().toString());
}
