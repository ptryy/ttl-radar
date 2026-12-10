import {
  buildAlertPayload,
  checkToJson,
  decideAlert,
  DEFAULT_CRITICAL_DAYS,
  DEFAULT_WARN_DAYS,
  evaluateCheck,
  exitCodeFor,
  formatAlertText,
  formatCheckTable,
  parseAlertState,
  resolveNetwork,
  scanContract,
  stateFromResult,
  validateThresholds,
  type AlertPayload,
  type AlertState,
  type FailOn,
  type NetworkName,
  type Thresholds,
} from "@ttl-radar/core";
import type { CliDeps } from "./deps.js";
import { fileExists, readJsonFile, writeTextFile, writeTextFileAtomic } from "./files.js";
import {
  checkWebhookUrl,
  readTelegramConfig,
  sendTelegram,
  sendWebhook,
  TELEGRAM_TOKEN_VAR,
  tokenRedactor,
  type TelegramConfig,
} from "./notifiers.js";
import { collectKeys, type ScanOptions } from "./scan-command.js";

export interface CheckOptions extends ScanOptions {
  warnDays?: string;
  criticalDays?: string;
  webhookUrl?: string;
  telegram?: boolean;
  stateFile?: string;
  failOn?: string;
}

interface Channels {
  thresholds: Thresholds;
  failOn: FailOn;
  webhook?: URL;
  telegram?: TelegramConfig;
}

function parseDays(raw: string | undefined, fallback: number): number {
  if (raw === undefined) return fallback;
  return raw.trim() === "" ? Number.NaN : Number(raw);
}

/** Checks every option before the network is touched, so a typo fails fast. The Telegram token is registered for redaction first. */
function readChannels(options: CheckOptions, env: Record<string, string | undefined>, setRedact: (fn: (text: string) => string) => void): Channels {
  const thresholds = validateThresholds(parseDays(options.warnDays, DEFAULT_WARN_DAYS), parseDays(options.criticalDays, DEFAULT_CRITICAL_DAYS));
  if (options.failOn !== undefined && options.failOn !== "warn" && options.failOn !== "critical") {
    throw new Error("--fail-on must be warn or critical");
  }
  const channels: Channels = { thresholds, failOn: options.failOn ?? "warn" };
  if (options.webhookUrl) channels.webhook = checkWebhookUrl(options.webhookUrl);
  if (options.telegram) {
    const token = env[TELEGRAM_TOKEN_VAR]?.trim();
    if (token) setRedact(tokenRedactor(token));
    channels.telegram = readTelegramConfig(env);
  }
  return channels;
}

/** A missing file is an empty state. An unreadable, corrupt or foreign file is also empty, with a warning. */
function readState(path: string, contractId: string, network: NetworkName, warn: (text: string) => void): AlertState | undefined {
  if (!fileExists(path)) return undefined;
  let json: unknown;
  try {
    json = readJsonFile(path, "state file");
  } catch (err) {
    warn(`warning: the state file is ignored: ${err instanceof Error ? err.message : "it cannot be read"}\n`);
    return undefined;
  }
  const read = parseAlertState(json, contractId, network);
  if (read.warning) warn(`warning: ${read.warning}\n`);
  return read.state;
}

/** Sends to every channel and returns what failed. One failing channel does not stop the other. */
async function deliver(channels: Channels, payload: AlertPayload, fetchImpl: typeof fetch): Promise<string[]> {
  const jobs: Array<Promise<void>> = [];
  if (channels.webhook) jobs.push(sendWebhook(channels.webhook, payload, fetchImpl));
  if (channels.telegram) jobs.push(sendTelegram(channels.telegram, formatAlertText(payload), fetchImpl));
  const settled = await Promise.allSettled(jobs);
  return settled.flatMap((s) => (s.status === "rejected" ? [s.reason instanceof Error ? s.reason.message : "an alert could not be delivered"] : []));
}

/**
 * Reads the contract like `scan`, judges every entry against the thresholds, and alerts when the picture
 * changed. Exit code: 0 nothing crossed, 1 tool error, 2 warn crossed, 3 critical crossed.
 * Reads the network, signs and sends no transaction.
 */
export async function runCheckCommand(
  contractId: string,
  options: CheckOptions,
  deps: CliDeps,
  setRedact: (fn: (text: string) => string) => void,
): Promise<number> {
  const channels = readChannels(options, deps.env, setRedact);
  const net = resolveNetwork(options.network, options.rpcUrl);
  const { keys, sources } = await collectKeys(contractId, net.name, options, deps);
  const scan = await scanContract({ rpc: deps.createRpc(net.rpcUrl), network: net.name, contractId, keys, keySources: sources, now: deps.now });
  const result = evaluateCheck(scan, channels.thresholds);

  const table = formatCheckTable(result);
  if (options.json === "-") {
    deps.stdout(checkToJson(result));
    deps.stderr(`${table}\n`);
  } else {
    deps.stdout(`${table}\n`);
    if (options.json) {
      writeTextFile(options.json, checkToJson(result), "check file");
      deps.stderr(`Check written to ${options.json}\n`);
    }
  }

  const problems: string[] = [];
  const hasChannel = channels.webhook !== undefined || channels.telegram !== undefined;
  if (options.stateFile && !hasChannel) deps.stderr("warning: --state-file has no effect without --webhook-url or --telegram\n");
  if (hasChannel) {
    const previous = options.stateFile ? readState(options.stateFile, contractId, net.name, deps.stderr) : undefined;
    const decision = decideAlert(previous, result);
    if (!decision.send) {
      if (result.level !== "ok") deps.stderr("Alert held: nothing changed since the last alert.\n");
    } else {
      const payload = buildAlertPayload(result, decision.previousLevel, decision.cleared);
      const failures = await deliver(channels, payload, deps.fetchImpl ?? fetch);
      problems.push(...failures);
      if (failures.length === 0) {
        deps.stderr(decision.cleared ? "Cleared alert sent.\n" : "Alert sent.\n");
        // The state is written only after delivery, so a failed alert is tried again on the next run.
        if (options.stateFile) {
          try {
            writeTextFileAtomic(options.stateFile, `${JSON.stringify(stateFromResult(result, result.checkedAt), null, 2)}\n`, "state file");
          } catch (err) {
            problems.push(err instanceof Error ? err.message : "the state file could not be written");
          }
        }
      }
    }
  }
  for (const p of problems) deps.stderr(`error: ${p}\n`);
  const code = exitCodeFor(result.level, channels.failOn);
  // An alert that was not delivered must not look like a clean run.
  return problems.length > 0 && code === 0 ? 1 : code;
}
