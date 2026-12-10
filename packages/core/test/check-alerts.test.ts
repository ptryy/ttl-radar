import { xdr } from "@stellar/stellar-sdk";
import { describe, expect, it } from "vitest";
import { buildAlertPayload, formatAlertText } from "../src/alert-payload.js";
import { decideAlert, parseAlertState, stateFromResult } from "../src/alert-state.js";
import { formatCheckTable } from "../src/check-format.js";
import { entryLevel, evaluateCheck, exitCodeFor, validateThresholds, ThresholdError } from "../src/check-levels.js";
import { contractDataKey, keyToBase64 } from "../src/ledger-keys.js";
import { LEDGER_SECONDS, SCAN_SCHEMA_ID, SCAN_SCHEMA_VERSION, type ScanEntry, type ScanResult } from "../src/scan-types.js";
import { testContractId } from "./helpers/fake-rpc.js";

const CONTRACT = testContractId(31);
const T = validateThresholds(10, 3);

function keyOf(i: number): string {
  return keyToBase64(contractDataKey(CONTRACT, xdr.ScVal.scvVec([xdr.ScVal.scvSymbol("Item"), xdr.ScVal.scvU32(i)])));
}

function live(i: number, days: number): ScanEntry {
  const ttlLedgers = Math.round((days * 86_400) / LEDGER_SECONDS);
  return {
    kind: "data",
    durability: "persistent",
    state: "live",
    liveUntilLedgerSeq: 1000 + ttlLedgers,
    ttlLedgers,
    ttlDays: days,
    key: keyOf(i),
    contract: CONTRACT,
  };
}

function other(i: number, state: ScanEntry["state"]): ScanEntry {
  const base: ScanEntry = { ...live(i, 0), state, ttlLedgers: null, ttlDays: null, liveUntilLedgerSeq: state === "missing" ? null : 0 };
  if (state === "archived") return { ...base, ttlLedgers: 0, ttlDays: 0 };
  if (state === "expired") return { ...base, durability: "temporary", ttlLedgers: -5, ttlDays: 0 };
  return base;
}

function scanOf(entries: ScanEntry[]): ScanResult {
  return {
    schema: SCAN_SCHEMA_ID,
    version: SCAN_SCHEMA_VERSION,
    network: "testnet",
    contractId: CONTRACT,
    latestLedger: 1000,
    scannedAt: "2026-12-01T00:00:00.000Z",
    ledgerSeconds: LEDGER_SECONDS,
    keySources: ["key-file"],
    summary: { entries: entries.length, live: 0, archived: 0, expired: 0, missing: 0, ttlUnknown: 0 },
    entries,
  };
}

describe("levels", () => {
  it("CHK-01 a value equal to a threshold counts as crossed, one step above does not", () => {
    expect(entryLevel(live(1, 3), T)).toBe("critical");
    expect(entryLevel(live(1, 3.1), T)).toBe("warn");
    expect(entryLevel(live(1, 10), T)).toBe("warn");
    expect(entryLevel(live(1, 10.1), T)).toBe("ok");
  });

  it("CHK-02 archived, expired and missing are critical, ttl-unknown is unknown", () => {
    expect(entryLevel(other(1, "archived"), T)).toBe("critical");
    expect(entryLevel(other(1, "expired"), T)).toBe("critical");
    expect(entryLevel(other(1, "missing"), T)).toBe("critical");
    expect(entryLevel(other(1, "ttl-unknown"), T)).toBe("unknown");
  });

  it("CHK-03 the contract level is the worst entry level and unknown does not raise it", () => {
    expect(evaluateCheck(scanOf([live(1, 50), other(2, "ttl-unknown")]), T).level).toBe("ok");
    expect(evaluateCheck(scanOf([live(1, 50), live(2, 8)]), T).level).toBe("warn");
    const r = evaluateCheck(scanOf([live(1, 8), live(2, 1), live(3, 50)]), T);
    expect(r.level).toBe("critical");
    expect(r.summary).toEqual({ entries: 3, ok: 1, warn: 1, critical: 1, unknown: 0 });
    expect(r.crossed.map((e) => e.level)).toEqual(["warn", "critical"]);
  });

  it("CHK-04 thresholds must be positive and critical must be lower than warn", () => {
    expect(() => validateThresholds(10, 10)).toThrow(ThresholdError);
    expect(() => validateThresholds(5, 10)).toThrow("lower than");
    expect(() => validateThresholds(0, 0)).toThrow("above 0");
    expect(() => validateThresholds(Number.NaN, 1)).toThrow("above 0");
    expect(() => validateThresholds(10, -1)).toThrow("above 0");
  });

  it("CHK-05 exit codes follow the level and --fail-on", () => {
    expect(exitCodeFor("ok", "warn")).toBe(0);
    expect(exitCodeFor("warn", "warn")).toBe(2);
    expect(exitCodeFor("critical", "warn")).toBe(3);
    expect(exitCodeFor("warn", "critical")).toBe(0);
    expect(exitCodeFor("critical", "critical")).toBe(3);
  });

  it("CHK-06 the table lists crossed entries only, and says so when there are none", () => {
    expect(formatCheckTable(evaluateCheck(scanOf([live(1, 50)]), T))).toContain("No entry crossed a threshold.");
    const text = formatCheckTable(evaluateCheck(scanOf([other(1, "archived"), live(2, 8)]), T));
    expect(text).toContain("Level: critical. Entries: 2. Critical: 1. Warn: 1.");
    expect(text.split("\n").filter((l) => /^(critical|warn)\s/.test(l))).toHaveLength(2);
  });
});

describe("repeat-alert hold", () => {
  const critical = evaluateCheck(scanOf([live(1, 2), live(2, 8)]), T);

  it("CHK-07 a first crossing sends, the same picture again does not", () => {
    expect(decideAlert(undefined, critical)).toEqual({ send: true, cleared: false, previousLevel: "ok" });
    const state = stateFromResult(critical, "2026-12-01T00:00:00.000Z");
    expect(decideAlert(state, critical).send).toBe(false);
  });

  it("CHK-08 a new key, a missing key or a key that changed level sends", () => {
    const state = stateFromResult(critical, "t");
    expect(decideAlert(state, evaluateCheck(scanOf([live(1, 2), live(2, 8), live(3, 9)]), T)).send).toBe(true);
    expect(decideAlert(state, evaluateCheck(scanOf([live(1, 2)]), T)).send).toBe(true);
    const escalated = decideAlert(state, evaluateCheck(scanOf([live(1, 2), live(2, 1)]), T));
    expect(escalated.send).toBe(true);
    const lowered = stateFromResult(evaluateCheck(scanOf([live(1, 9), live(2, 8)]), T), "t");
    expect(decideAlert(lowered, critical)).toMatchObject({ send: true, previousLevel: "warn" });
  });

  it("CHK-09 back to ok sends one cleared alert, then nothing", () => {
    const state = stateFromResult(critical, "t");
    const ok = evaluateCheck(scanOf([live(1, 50)]), T);
    expect(decideAlert(state, ok)).toEqual({ send: true, cleared: true, previousLevel: "critical" });
    expect(decideAlert(stateFromResult(ok, "t"), ok).send).toBe(false);
    expect(decideAlert(undefined, ok).send).toBe(false);
  });

  it("CHK-10 a corrupt or foreign state file is empty and says why", () => {
    const good = stateFromResult(critical, "2026-12-01T00:00:00.000Z");
    expect(parseAlertState(JSON.parse(JSON.stringify(good)), CONTRACT, "testnet").state).toEqual(good);
    expect(parseAlertState(good, CONTRACT, "mainnet")).toMatchObject({ state: undefined, warning: expect.stringContaining("another contract or network") });
    expect(parseAlertState(good, testContractId(32), "testnet").state).toBeUndefined();
    for (const bad of [null, [], "x", {}, { ...good, level: "red" }, { ...good, crossed: "no" }, { ...good, crossed: [{ key: 1, level: "warn" }] }, { ...good, alertedAt: "never" }]) {
      const r = parseAlertState(bad, CONTRACT, "testnet");
      expect(r.state).toBeUndefined();
      expect(r.warning).toContain("ignored");
    }
  });
});

describe("alert payload", () => {
  const result = evaluateCheck(scanOf([live(1, 2), live(2, 8)]), T);

  it("CHK-11 has the fields the webhook promises", () => {
    const p = buildAlertPayload(result, "ok", false);
    expect(Object.keys(p)).toEqual(["schema", "version", "network", "contractId", "level", "previousLevel", "cleared", "checkedAt", "latestLedger", "thresholds", "entries"]);
    expect(p).toMatchObject({
      schema: "ttl-radar/alert",
      version: 1,
      network: "testnet",
      contractId: CONTRACT,
      level: "critical",
      previousLevel: "ok",
      cleared: false,
      checkedAt: "2026-12-01T00:00:00.000Z",
      latestLedger: 1000,
      thresholds: { warnDays: 10, criticalDays: 3 },
    });
    expect(p.entries.map((e) => e.level)).toEqual(["critical", "warn"]);
    expect(p.entries[0]).toMatchObject({ kind: "data", state: "live", key: keyOf(1) });
  });

  it("CHK-12 text starts with the level in capitals, lists up to 10 entries and counts the rest", () => {
    const many = evaluateCheck(scanOf(Array.from({ length: 13 }, (_, i) => live(i, 2))), T);
    const lines = formatAlertText(buildAlertPayload(many, "ok", false)).split("\n");
    expect(lines[0]).toMatch(/^CRITICAL: testnet C[A-Z0-9]{3}\.\.\.[A-Z0-9]{4}$/);
    expect(lines).toHaveLength(12);
    expect(lines[1]).toMatch(/^data \S+: 2\.0 days left \(until ledger \d+\)$/);
    expect(lines[11]).toBe("+3 more");
  });

  it("CHK-13 a cleared alert says cleared and lists no entries", () => {
    const ok = evaluateCheck(scanOf([live(1, 50)]), T);
    const p = buildAlertPayload(ok, "critical", true);
    expect(p).toMatchObject({ cleared: true, level: "ok", previousLevel: "critical", entries: [] });
    const text = formatAlertText(p);
    expect(text.startsWith("CLEARED: testnet ")).toBe(true);
    expect(text.split("\n")).toHaveLength(2);
  });

  it("CHK-14 an archived entry reads as its state, not as days left", () => {
    const r = evaluateCheck(scanOf([other(1, "archived")]), T);
    expect(formatAlertText(buildAlertPayload(r, "ok", false))).toMatch(/\ndata \S+: archived \(until ledger 0\)$/);
  });
});
