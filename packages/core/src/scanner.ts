// Reads the TTL of a contract's entries and sorts them by urgency. Read only: it never signs or sends.
import { xdr } from "@stellar/stellar-sdk";
import { probeZeroTtl, type ProbeVerdict } from "./archive-probe.js";
import { balanceKey } from "./balance-keys.js";
import { readEntryStates, readInstance } from "./entry-state.js";
import type { ScanKeyFile } from "./key-file.js";
import { NETWORKS } from "./network-presets.js";
import { codeKeyFromInstance, instanceKey, keyToBase64 } from "./ledger-keys.js";
import { checkPassphrase } from "./restore-guards.js";
import {
  LEDGER_SECONDS,
  SCAN_SCHEMA_ID,
  SCAN_SCHEMA_VERSION,
  type KeySource,
  type ScanDurability,
  type ScanEntry,
  type ScanKind,
  type ScanResult,
  type ScanState,
  type ScanSummary,
} from "./scan-types.js";
import type { EntryState, NetworkName, RpcLike } from "./types.js";

export const NOTE_ISSUE_990 = "RPC returned TTL 0 for a live entry (stellar-rpc issue 990)";
export const NOTE_UNCONFIRMED = "TTL 0, live or archived could not be confirmed";
export const NOTE_ARCHIVED_BY_PROBE = "RPC returned TTL 0, a restore simulation confirmed the entry is archived";
export const NOTE_TEMPORARY_ZERO = "TTL 0 on a temporary entry, state could not be confirmed";
export const NOTE_NO_INSTANCE = "no instance entry on this network, check the contract ID and --network";

export interface ScanInput {
  rpc: RpcLike;
  network: NetworkName;
  contractId: string;
  keys: ScanKeyFile;
  keySources: KeySource[];
  now?: () => Date;
}

interface Target {
  key: xdr.LedgerKey;
  kind: ScanKind;
  durability: ScanDurability;
  contract: string;
}

const STATE_RANK: Record<ScanState, number> = { archived: 0, expired: 1, missing: 2, "ttl-unknown": 3, live: 4 };

/** Contract data keys carry their durability. Instance and code entries are persistent. */
function durabilityOf(key: xdr.LedgerKey): ScanDurability {
  const isData = key.switch().value === xdr.LedgerEntryType.contractData().value;
  return isData && key.contractData().durability().value === xdr.ContractDataDurability.temporary().value
    ? "temporary"
    : "persistent";
}

function target(key: xdr.LedgerKey, kind: ScanKind, contract: string): Target {
  return { key, kind, durability: durabilityOf(key), contract };
}

/** One entry per key. A key listed as data and as a balance is a balance. */
function collectTargets(contractId: string, keys: ScanKeyFile, code: xdr.LedgerKey | undefined): Target[] {
  // The instance row comes first and wins, so a key source that lists the instance key adds no second row.
  const byKey = new Map<string, Target>();
  const instance = target(instanceKey(contractId), "instance", contractId);
  byKey.set(keyToBase64(instance.key), instance);
  const add = (t: Target): void => {
    if (byKey.get(keyToBase64(t.key))?.kind === "instance") return;
    byKey.set(keyToBase64(t.key), t);
  };
  if (code) add(target(code, "code", contractId));
  for (const k of [...keys.persistent, ...keys.temporary]) add(target(k, "data", contractId));
  for (const token of keys.balances) add(target(balanceKey(token, contractId), "balance", token));
  return [...byKey.values()];
}

function days(ttlLedgers: number): number {
  return Math.round(((ttlLedgers * LEDGER_SECONDS) / 86_400) * 10) / 10 + 0;
}

function build(t: Target, state: ScanState, liveUntil: number | null, latest: number, note?: string): ScanEntry {
  let ttlLedgers: number | null = null;
  if (liveUntil !== null && state !== "ttl-unknown") ttlLedgers = liveUntil === 0 ? 0 : liveUntil - latest;
  return {
    kind: t.kind,
    durability: t.durability,
    state,
    liveUntilLedgerSeq: liveUntil,
    ttlLedgers,
    ttlDays: ttlLedgers === null ? null : days(ttlLedgers),
    key: keyToBase64(t.key),
    contract: t.contract,
    ...(note ? { note } : {}),
  };
}

/** Judges one entry from what the RPC returned. A persistent entry with TTL 0 needs the probe. */
function judge(t: Target, s: EntryState, latest: number, verdicts: Map<string, ProbeVerdict>): ScanEntry {
  if (s.status === "missing" || s.liveUntilLedgerSeq === undefined) return build(t, "missing", null, latest);
  const liveUntil = s.liveUntilLedgerSeq;
  if (liveUntil > 0) {
    if (liveUntil >= latest) return build(t, "live", liveUntil, latest);
    return build(t, t.durability === "temporary" ? "expired" : "archived", liveUntil, latest);
  }
  if (t.durability === "temporary") return build(t, "ttl-unknown", 0, latest, NOTE_TEMPORARY_ZERO);
  const verdict = verdicts.get(s.key);
  if (verdict === "archived") return build(t, "archived", 0, latest, NOTE_ARCHIVED_BY_PROBE);
  if (verdict === "live") return build(t, "ttl-unknown", 0, latest, NOTE_ISSUE_990);
  return build(t, "ttl-unknown", 0, latest, NOTE_UNCONFIRMED);
}

/** Archived, expired and missing first, then ttl-unknown, then live by TTL ascending. Ties by key. */
export function sortEntries(entries: ScanEntry[]): ScanEntry[] {
  const group = (e: ScanEntry): number => (e.state === "live" ? 2 : e.state === "ttl-unknown" ? 1 : 0);
  return [...entries].sort(
    (a, b) =>
      group(a) - group(b) ||
      (group(a) === 0 ? STATE_RANK[a.state] - STATE_RANK[b.state] : 0) ||
      (a.state === "live" ? (a.ttlLedgers ?? 0) - (b.ttlLedgers ?? 0) : 0) ||
      (a.key < b.key ? -1 : a.key > b.key ? 1 : 0),
  );
}

export function summarize(entries: readonly ScanEntry[]): ScanSummary {
  const count = (s: ScanState): number => entries.filter((e) => e.state === s).length;
  return {
    entries: entries.length,
    live: count("live"),
    archived: count("archived"),
    expired: count("expired"),
    missing: count("missing"),
    ttlUnknown: count("ttl-unknown"),
  };
}

export async function scanContract(input: ScanInput): Promise<ScanResult> {
  const { rpc, network, contractId } = input;
  const passphrase = NETWORKS[network].passphrase;
  await checkPassphrase(rpc, passphrase);

  const instance = await readInstance(rpc, contractId);
  const code = instance.data ? codeKeyFromInstance(instance.data) : undefined;
  const targets = collectTargets(contractId, input.keys, code);
  // One read for every key. Every row is judged against the highest latest ledger seen across the pages of that read.
  const { latestLedger: latest, states } = await readEntryStates(rpc, targets.map((t) => t.key));
  const byKey = new Map(states.map((s) => [s.key, s]));

  const zeroTtl = targets.filter((t) => t.durability === "persistent" && byKey.get(keyToBase64(t.key))?.liveUntilLedgerSeq === 0);
  const verdicts = await probeZeroTtl(rpc, passphrase, zeroTtl.map((t) => t.key));

  const entries = targets.map((t) => {
    const s = byKey.get(keyToBase64(t.key));
    if (!s) throw new Error("the RPC read dropped a requested key");
    const row = judge(t, s, latest, verdicts);
    return t.kind === "instance" && row.state === "missing" ? { ...row, note: NOTE_NO_INSTANCE } : row;
  });

  const sorted = sortEntries(entries);
  return {
    schema: SCAN_SCHEMA_ID,
    version: SCAN_SCHEMA_VERSION,
    network,
    contractId,
    latestLedger: latest,
    scannedAt: (input.now ?? (() => new Date()))().toISOString(),
    ledgerSeconds: LEDGER_SECONDS,
    keySources: input.keySources,
    summary: summarize(sorted),
    entries: sorted,
  };
}
