// What an alert says. The webhook gets the JSON, Telegram gets the plain text built from the same payload.
import { shortContract, shortKey } from "./scan-format.js";
import type { AlertLevel, CheckResult, CrossedEntry, Thresholds } from "./check-levels.js";
import type { NetworkName } from "./types.js";

export const ALERT_SCHEMA_ID = "ttl-radar/alert";
export const ALERT_SCHEMA_VERSION = 1;
export const TELEGRAM_MAX_LINES = 10;

export interface AlertPayload {
  schema: typeof ALERT_SCHEMA_ID;
  version: typeof ALERT_SCHEMA_VERSION;
  network: NetworkName;
  contractId: string;
  level: AlertLevel;
  previousLevel: AlertLevel;
  /** True when the contract went back to ok after an earlier alert. `entries` is empty then. */
  cleared: boolean;
  checkedAt: string;
  latestLedger: number;
  thresholds: Thresholds;
  entries: CrossedEntry[];
}

export function buildAlertPayload(result: CheckResult, previousLevel: AlertLevel, cleared: boolean): AlertPayload {
  return {
    schema: ALERT_SCHEMA_ID,
    version: ALERT_SCHEMA_VERSION,
    network: result.network,
    contractId: result.contractId,
    level: result.level,
    previousLevel,
    cleared,
    checkedAt: result.checkedAt,
    latestLedger: result.latestLedger,
    thresholds: result.thresholds,
    entries: result.crossed,
  };
}

function entryLine(e: CrossedEntry): string {
  const when =
    e.state !== "live" || e.ttlDays === null ? e.state : `${e.ttlDays.toFixed(1)} days left`;
  const until = e.liveUntilLedgerSeq === null ? "" : ` (until ledger ${e.liveUntilLedgerSeq})`;
  return `${e.kind} ${shortKey(e.key)}: ${when}${until}`;
}

/** Plain text for a chat. At most 10 entry lines, then a count of the rest. */
export function formatAlertText(p: AlertPayload): string {
  const where = `${p.network} ${shortContract(p.contractId)}`;
  if (p.cleared) {
    return [`CLEARED: ${where}`, `No entry is at or below ${p.thresholds.warnDays} days any more. The last alert was ${p.previousLevel}.`].join("\n");
  }
  const lines = [`${p.level.toUpperCase()}: ${where}`, ...p.entries.slice(0, TELEGRAM_MAX_LINES).map(entryLine)];
  if (p.entries.length > TELEGRAM_MAX_LINES) lines.push(`+${p.entries.length - TELEGRAM_MAX_LINES} more`);
  return lines.join("\n");
}
