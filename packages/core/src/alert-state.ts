// The repeat-alert hold. The state file remembers what the last delivered alert said, so a cron job
// that runs every hour does not send the same alert every hour. Pure: reading and writing the file
// is the caller's job. A state file is untrusted input.
import { StrKey } from "@stellar/stellar-sdk";
import type { AlertLevel, CheckResult, CrossedLevel } from "./check-levels.js";
import type { NetworkName } from "./types.js";

export const STATE_SCHEMA_ID = "ttl-radar/alert-state";
export const STATE_SCHEMA_VERSION = 1;
const MAX_STATE_KEYS = 100_002;

export interface AlertState {
  schema: typeof STATE_SCHEMA_ID;
  version: typeof STATE_SCHEMA_VERSION;
  contractId: string;
  network: NetworkName;
  /** Level of the last delivered alert. `ok` after a cleared alert. */
  level: AlertLevel;
  /** The crossed keys of that alert with their level, sorted by key. */
  crossed: Array<{ key: string; level: CrossedLevel }>;
  alertedAt: string;
}

export interface AlertDecision {
  send: boolean;
  cleared: boolean;
  previousLevel: AlertLevel;
}

export type StateRead = { state: AlertState | undefined; warning?: string };

const LEVELS: readonly AlertLevel[] = ["ok", "warn", "critical"];

/** Reads a state file's JSON. Anything corrupt or about another contract or network is treated as empty. */
export function parseAlertState(json: unknown, contractId: string, network: NetworkName): StateRead {
  const bad = (why: string): StateRead => ({ state: undefined, warning: `the state file is ignored: ${why}` });
  if (typeof json !== "object" || json === null || Array.isArray(json)) return bad("it is not a state object");
  const s = json as Record<string, unknown>;
  if (s.schema !== STATE_SCHEMA_ID || s.version !== STATE_SCHEMA_VERSION) return bad("it is not a ttl-radar state file");
  if (typeof s.contractId !== "string" || !StrKey.isValidContract(s.contractId)) return bad("its contract is not valid");
  if (s.contractId !== contractId || s.network !== network) return bad("it belongs to another contract or network");
  if (typeof s.level !== "string" || !LEVELS.includes(s.level as AlertLevel)) return bad("its level is not valid");
  if (typeof s.alertedAt !== "string" || Number.isNaN(Date.parse(s.alertedAt))) return bad("its time is not valid");
  if (!Array.isArray(s.crossed) || s.crossed.length > MAX_STATE_KEYS) return bad("its key list is not valid");
  const crossed: AlertState["crossed"] = [];
  for (const item of s.crossed as unknown[]) {
    const c = item as { key?: unknown; level?: unknown } | null;
    if (typeof c !== "object" || c === null || typeof c.key !== "string" || (c.level !== "warn" && c.level !== "critical")) {
      return bad("its key list is not valid");
    }
    crossed.push({ key: c.key, level: c.level });
  }
  return { state: { schema: STATE_SCHEMA_ID, version: STATE_SCHEMA_VERSION, contractId, network, level: s.level as AlertLevel, crossed, alertedAt: s.alertedAt } };
}

function signature(crossed: AlertState["crossed"]): string {
  return crossed.map((c) => `${c.level}:${c.key}`).sort().join("\n");
}

export function stateFromResult(result: CheckResult, alertedAt: string): AlertState {
  const crossed = result.crossed.map((e) => ({ key: e.key, level: e.level })).sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  return { schema: STATE_SCHEMA_ID, version: STATE_SCHEMA_VERSION, contractId: result.contractId, network: result.network, level: result.level, crossed, alertedAt };
}

/**
 * Alert when the contract level, the set of crossed keys or any key's level differs from the last
 * delivered alert. Going back to ok sends one cleared alert. No stored state counts as ok.
 */
export function decideAlert(previous: AlertState | undefined, result: CheckResult): AlertDecision {
  const previousLevel = previous?.level ?? "ok";
  if (result.level === "ok") return { send: previousLevel !== "ok", cleared: previousLevel !== "ok", previousLevel };
  const changed = result.level !== previousLevel || signature(previous?.crossed ?? []) !== signature(stateFromResult(result, "").crossed);
  return { send: changed, cleared: false, previousLevel };
}
