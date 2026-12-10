// Plain text view of a check, for the terminal, and the JSON text of `check --json`.
import type { CheckResult } from "./check-levels.js";
import { renderTable, shortKey } from "./scan-format.js";

export function formatCheckTable(r: CheckResult): string {
  const s = r.summary;
  const out = [
    `Contract ${r.contractId} on ${r.network}, ledger ${r.latestLedger}. Warn at ${r.thresholds.warnDays} days or less, critical at ${r.thresholds.criticalDays} days or less.`,
    `Level: ${r.level}. Entries: ${s.entries}. Critical: ${s.critical}. Warn: ${s.warn}. OK: ${s.ok}. TTL unknown: ${s.unknown}.`,
  ];
  if (r.crossed.length === 0) return [...out, "", "No entry crossed a threshold."].join("\n");
  const rows = r.crossed.map((e) => [
    e.level,
    e.state,
    e.kind,
    shortKey(e.key),
    e.ttlDays === null ? "-" : e.ttlDays.toFixed(1),
    e.liveUntilLedgerSeq === null ? "-" : String(e.liveUntilLedgerSeq),
  ]);
  return [...out, "", ...renderTable(["Level", "State", "Kind", "Key", "Days left", "Live until ledger"], rows, 4, 5)].join("\n");
}

export function checkToJson(r: CheckResult): string {
  return `${JSON.stringify(r, null, 2)}\n`;
}
