import {
  createExtendPlan,
  extendPlanToJson,
  formatExtendPlan,
  loadSigner,
  resolveNetwork,
  runExtend,
  stroopsToXlm,
  xlmToStroops,
  type ExtendPlan,
  type ExtendReport,
  type Signer,
  type TargetFlag,
} from "@ttl-radar/core";
import { StrKey } from "@stellar/stellar-sdk";
import type { CliDeps } from "./deps.js";
import { writeTextFile } from "./files.js";
import { EXIT_FAILED, EXIT_FEE_STOP, EXIT_OK, parseTimeout } from "./restore-command.js";
import { collectKeys } from "./scan-command.js";

export interface ExtendOptions {
  network: string;
  targetDays?: string;
  targetLedgers?: string;
  targetDate?: string;
  skipWithin?: string;
  rpcUrl?: string;
  keys?: string;
  keysUrl?: string;
  fromExplorer?: boolean;
  dryRun?: boolean;
  source?: string;
  maxTotalFee?: string;
  secretFile?: string;
  inclusionFee?: string;
  txTimeout?: string;
  json?: string;
}

/** Exactly one of the three target flags must be set. */
function targetFlag(options: ExtendOptions): TargetFlag {
  const given: TargetFlag[] = [];
  if (options.targetDays !== undefined) given.push({ kind: "days", text: options.targetDays });
  if (options.targetLedgers !== undefined) given.push({ kind: "ledgers", text: options.targetLedgers });
  if (options.targetDate !== undefined) given.push({ kind: "date", text: options.targetDate });
  const [only] = given;
  if (given.length !== 1 || !only) {
    throw new Error("give exactly one target: --target-days <d>, --target-ledgers <n> or --target-date <YYYY-MM-DD>");
  }
  return only;
}

/**
 * Plans an extension and, without --dry-run, sends it. A dry run needs no secret and reads the network only.
 * Exit codes: 0 done, 1 error or failed transaction, 2 stopped by the fee ceiling.
 */
export async function runExtendCommand(
  contractId: string,
  options: ExtendOptions,
  deps: CliDeps,
  onSigner: (signer: Signer) => void,
): Promise<number> {
  const target = targetFlag(options);
  const net = resolveNetwork(options.network, options.rpcUrl);
  const dryRun = Boolean(options.dryRun);
  if (!dryRun && options.source !== undefined) {
    throw new Error("--source only works with --dry-run. Without it the transactions are signed by the account of the secret key");
  }
  if (options.source !== undefined && !StrKey.isValidEd25519PublicKey(options.source)) {
    throw new Error("--source must be a public key (G...)");
  }
  const timeoutSeconds = parseTimeout(options.txTimeout);
  const maxTotalFeeStroops = options.maxTotalFee === undefined ? undefined : xlmToStroops(options.maxTotalFee);
  if (!dryRun && net.name === "mainnet" && maxTotalFeeStroops === undefined) {
    throw new Error("signing on mainnet needs --max-total-fee <xlm>, the most this run may spend");
  }

  // A dry run never reads the secret, even when one is set.
  let signer: Signer | undefined;
  if (!dryRun) {
    signer = loadSigner({ env: deps.env, secretFile: options.secretFile });
    onSigner(signer);
  }
  const { keys, sources } = await collectKeys(contractId, net.name, options, deps);
  const rpc = deps.createRpc(net.rpcUrl);
  const plan = await createExtendPlan({
    rpc,
    network: net.name,
    contractId,
    keys,
    keySources: sources,
    target,
    skipWithinDays: options.skipWithin,
    simulationSource: signer?.publicKey ?? options.source,
    inclusionFee: options.inclusionFee,
    now: deps.now,
  });

  deps.stdout(`${formatExtendPlan(plan)}\n`);
  if (options.json) {
    writeTextFile(options.json, extendPlanToJson(plan), "extend plan file");
    deps.stderr(`Plan written to ${options.json}\n`);
  }
  if (dryRun) {
    deps.stdout("Dry run: nothing was signed or sent.\n");
    return EXIT_OK;
  }
  if (!signer || plan.transactions.length === 0) return EXIT_OK;

  const report = await runExtend({
    rpc,
    plan,
    signer,
    maxTotalFeeStroops,
    inclusionFee: options.inclusionFee,
    timeoutSeconds,
    logger: { info: (m) => deps.stderr(`${m}\n`), warn: (m) => deps.stderr(`warning: ${m}\n`) },
  });
  deps.stdout(`${summarize(report, plan)}\n`);
  if (report.failed) return EXIT_FAILED;
  if (report.stoppedByFeeCeiling) return EXIT_FEE_STOP;
  return EXIT_OK;
}

function summarize(report: ExtendReport, plan: ExtendPlan): string {
  const lines: string[] = [];
  for (const s of report.sent) {
    lines.push(`Tx ${s.index}: ${s.entries} entries extended, fee ${stroopsToXlm(s.feeCharged)} XLM, hash ${s.hash}`);
  }
  for (const k of report.skipped) lines.push(`Tx ${k.index}: every entry is already extended, skipped`);
  if (report.stoppedByFeeCeiling) {
    const c = report.stoppedByFeeCeiling;
    lines.push(
      `Stopped before transaction ${c.index}: it could cost up to ${stroopsToXlm(c.nextMaxFee)} XLM, ` +
        `${stroopsToXlm(c.countedFee)} XLM is counted and the ceiling is ${stroopsToXlm(c.maxTotalFee)} XLM. ` +
        "Run the same command with a higher --max-total-fee to continue.",
    );
  }
  if (report.failed) {
    const f = report.failed;
    lines.push(`Transaction ${f.index} failed${f.hash ? ` (hash ${f.hash})` : ""}: ${f.reason}. Run the same command again to continue.`);
  }
  lines.push(
    `${report.complete ? "Done" : "Not finished"}: ${report.sent.length} of ${plan.transactions.length} transactions sent, ` +
      `fee charged ${stroopsToXlm(report.totalFee)} XLM.`,
  );
  return lines.join("\n");
}
