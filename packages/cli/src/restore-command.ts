import {
  loadSigner,
  resolveNetwork,
  runRestore,
  stroopsToXlm,
  validatePlan,
  xlmToStroops,
  type RestoreMode,
  type RestoreReport,
  type Signer,
} from "@ttl-radar/core";
import { StrKey } from "@stellar/stellar-sdk";
import type { CliDeps } from "./deps.js";
import { readJsonFile, writeTextFile } from "./files.js";

export interface RestoreOptions {
  network?: string;
  txTimeout?: string;
  rpcUrl?: string;
  maxTotalFee?: string;
  secretFile?: string;
  unsigned?: boolean;
  source?: string;
  out?: string;
  inclusionFee?: string;
}

/** Exit codes: 0 done, 1 error or failed transaction, 2 stopped by the fee ceiling. */
export const EXIT_OK = 0;
export const EXIT_FAILED = 1;
export const EXIT_FEE_STOP = 2;

export async function runRestoreCommand(
  planFile: string,
  options: RestoreOptions,
  deps: CliDeps,
  onSigner: (signer: Signer) => void,
): Promise<number> {
  const plan = validatePlan(readJsonFile(planFile, "plan file"));
  if (options.network !== undefined && options.network !== plan.network) {
    throw new Error(`--network does not match the plan: the plan is for ${plan.network}`);
  }
  if (plan.network === "mainnet" && options.network === undefined) {
    throw new Error("this plan is for mainnet: repeat it with --network mainnet to confirm");
  }
  if (!options.unsigned && (options.source !== undefined || options.out !== undefined)) {
    throw new Error("--source and --out only work with --unsigned. Without it the transactions are signed and sent");
  }
  const timeoutSeconds = parseTimeout(options.txTimeout);
  const net = resolveNetwork(plan.network, options.rpcUrl);
  const maxTotalFeeStroops = options.maxTotalFee === undefined ? undefined : xlmToStroops(options.maxTotalFee);

  let mode: RestoreMode;
  if (options.unsigned) {
    if (options.secretFile) throw new Error("--unsigned and --secret-file cannot be used together, nothing is signed with --unsigned");
    if (!options.source || !StrKey.isValidEd25519PublicKey(options.source)) {
      throw new Error("--unsigned needs --source <public key of the account that will sign>");
    }
    mode = { kind: "unsigned", sourcePublicKey: options.source };
  } else {
    const signer = loadSigner({ env: deps.env, secretFile: options.secretFile });
    onSigner(signer);
    mode = { kind: "sign", signer };
  }

  const report = await runRestore({
    rpc: deps.createRpc(net.rpcUrl),
    plan,
    mode,
    maxTotalFeeStroops,
    inclusionFee: options.inclusionFee,
    timeoutSeconds,
    logger: { info: (m) => deps.stderr(`${m}\n`), warn: (m) => deps.stderr(`warning: ${m}\n`) },
  });

  if (options.unsigned) writeUnsigned(report, options, deps);
  deps.stdout(`${summarize(report, Boolean(options.unsigned))}\n`);
  if (report.failed) return EXIT_FAILED;
  if (report.stoppedByFeeCeiling) return EXIT_FEE_STOP;
  return EXIT_OK;
}

const MIN_TIMEOUT_SECONDS = 30;
const MAX_TIMEOUT_SECONDS = 7 * 24 * 3600;

export function parseTimeout(text: string | undefined): number | undefined {
  if (text === undefined) return undefined;
  const n = /^[0-9]{1,7}$/.test(text) ? Number(text) : Number.NaN;
  if (!(n >= MIN_TIMEOUT_SECONDS && n <= MAX_TIMEOUT_SECONDS)) {
    throw new Error(`--tx-timeout must be a whole number of seconds from ${MIN_TIMEOUT_SECONDS} to ${MAX_TIMEOUT_SECONDS}`);
  }
  return n;
}

const ORDER_RULE =
  "Sign and submit the transactions in the order of their index, and wait for each to succeed before the next. " +
  "Each one expires at its expiresAt time.\n";

function writeUnsigned(report: RestoreReport, options: RestoreOptions, deps: CliDeps): void {
  const text = `${JSON.stringify(
    { network: report.network, contractId: report.contractId, source: report.source, order: ORDER_RULE.trim(), transactions: report.unsigned },
    null,
    2,
  )}\n`;
  if (options.out) {
    writeTextFile(options.out, text, "unsigned transactions");
    deps.stderr(`Unsigned transactions written to ${options.out}\n`);
    deps.stderr(ORDER_RULE);
  } else {
    deps.stdout(text);
  }
}

function summarize(report: RestoreReport, unsigned: boolean): string {
  const lines: string[] = [];
  for (const s of report.sent) {
    lines.push(`Tx ${s.index}: ${s.entries} entries restored, fee ${stroopsToXlm(s.feeCharged)} XLM, hash ${s.hash}`);
  }
  for (const u of report.unsigned) {
    lines.push(`Tx ${u.index}: ${u.entries} entries, sequence ${u.sequence}, up to ${stroopsToXlm(u.maxFee)} XLM, exported unsigned${u.expiresAt ? `, expires ${u.expiresAt}` : ""}`);
  }
  for (const k of report.skipped) lines.push(`Tx ${k.index}: every entry is already live, skipped`);
  if (report.stoppedByFeeCeiling) {
    const c = report.stoppedByFeeCeiling;
    lines.push(
      `Stopped before transaction ${c.index}: it could cost up to ${stroopsToXlm(c.nextMaxFee)} XLM, ` +
        `${stroopsToXlm(c.spent)} XLM is spent and the ceiling is ${stroopsToXlm(c.maxTotalFee)} XLM. ` +
        "Run the same command with a higher --max-total-fee to continue.",
    );
  }
  if (report.failed) {
    const f = report.failed;
    lines.push(`Transaction ${f.index} failed${f.hash ? ` (hash ${f.hash})` : ""}: ${f.reason}. Run the same command again to continue.`);
  }
  const done = unsigned ? report.unsigned.length : report.sent.length;
  lines.push(
    `${report.complete ? "Done" : "Not finished"}: ${done} transactions ${unsigned ? "exported" : "sent"}, ` +
      `${unsigned ? "maximum fee" : "fee charged"} ${stroopsToXlm(report.totalFee)} XLM.`,
  );
  return lines.join("\n");
}
