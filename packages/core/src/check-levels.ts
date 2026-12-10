// Turns a scan into alert levels. Pure: no network, no clock. A threshold counts as crossed when the
// TTL is at or below it, so an entry with exactly 7.0 days left is critical at --critical-days 7.
import type { ScanEntry, ScanResult } from "./scan-types.js";
import type { NetworkName } from "./types.js";

export const CHECK_SCHEMA_ID = "ttl-radar/check";
export const CHECK_SCHEMA_VERSION = 1;
export const DEFAULT_WARN_DAYS = 30;
export const DEFAULT_CRITICAL_DAYS = 7;

export type AlertLevel = "ok" | "warn" | "critical";
/** `unknown` is an entry whose TTL could not be read. It is reported and never counted as crossed. */
export type EntryLevel = AlertLevel | "unknown";
export type CrossedLevel = Exclude<AlertLevel, "ok">;
export type FailOn = "warn" | "critical";

export interface Thresholds {
  warnDays: number;
  criticalDays: number;
}

export type CrossedEntry = ScanEntry & { level: CrossedLevel };

export interface CheckSummary {
  entries: number;
  ok: number;
  warn: number;
  critical: number;
  unknown: number;
}

export interface CheckResult {
  schema: typeof CHECK_SCHEMA_ID;
  version: typeof CHECK_SCHEMA_VERSION;
  network: NetworkName;
  contractId: string;
  latestLedger: number;
  checkedAt: string;
  thresholds: Thresholds;
  level: AlertLevel;
  summary: CheckSummary;
  /** Entries at warn or critical, most urgent first (the scan order). */
  crossed: CrossedEntry[];
}

export class ThresholdError extends Error {
  override name = "ThresholdError";
}

const RANK: Record<AlertLevel, number> = { ok: 0, warn: 1, critical: 2 };

export function worseLevel(a: AlertLevel, b: AlertLevel): AlertLevel {
  return RANK[a] >= RANK[b] ? a : b;
}

/** Both must be positive and the critical limit must be the lower one. */
export function validateThresholds(warnDays: number, criticalDays: number): Thresholds {
  for (const [name, v] of [["--warn-days", warnDays], ["--critical-days", criticalDays]] as const) {
    if (!Number.isFinite(v) || v <= 0) throw new ThresholdError(`${name} must be a number above 0`);
  }
  if (criticalDays >= warnDays) throw new ThresholdError("--critical-days must be lower than --warn-days");
  return { warnDays, criticalDays };
}

/** Archived, expired and missing entries are critical whatever their TTL says. */
export function entryLevel(e: ScanEntry, t: Thresholds): EntryLevel {
  if (e.state === "archived" || e.state === "expired" || e.state === "missing") return "critical";
  if (e.state === "ttl-unknown" || e.ttlDays === null) return "unknown";
  if (e.ttlDays <= t.criticalDays) return "critical";
  if (e.ttlDays <= t.warnDays) return "warn";
  return "ok";
}

export function evaluateCheck(scan: ScanResult, thresholds: Thresholds): CheckResult {
  const summary: CheckSummary = { entries: scan.entries.length, ok: 0, warn: 0, critical: 0, unknown: 0 };
  const crossed: CrossedEntry[] = [];
  let level: AlertLevel = "ok";
  for (const e of scan.entries) {
    const l = entryLevel(e, thresholds);
    summary[l] += 1;
    if (l === "warn" || l === "critical") {
      crossed.push({ ...e, level: l });
      level = worseLevel(level, l);
    }
  }
  return {
    schema: CHECK_SCHEMA_ID,
    version: CHECK_SCHEMA_VERSION,
    network: scan.network,
    contractId: scan.contractId,
    latestLedger: scan.latestLedger,
    checkedAt: scan.scannedAt,
    thresholds,
    level,
    summary,
    crossed,
  };
}

export const EXIT_OK = 0;
export const EXIT_WARN = 2;
export const EXIT_CRITICAL = 3;

/** 0 nothing crossed, 2 warn, 3 critical. With failOn critical a warn exits 0. */
export function exitCodeFor(level: AlertLevel, failOn: FailOn): number {
  if (level === "critical") return EXIT_CRITICAL;
  if (level === "warn" && failOn === "warn") return EXIT_WARN;
  return EXIT_OK;
}
