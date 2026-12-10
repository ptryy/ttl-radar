import { describe, expect, it } from "vitest";
import { resolveSkipWithin, resolveTarget } from "../src/extend-target.js";
import { parseStateArchival, readStateArchival } from "../src/state-archival.js";
import { MissingConfigSettingError } from "../src/network-limits.js";
import { MAX_ENTRY_TTL, MIN_PERSISTENT_TTL, createExtendChain } from "./helpers/extend-chain.js";

const NOW = new Date("2026-12-01T00:00:00.000Z");
const CEILING = MAX_ENTRY_TTL;

describe("extend target", () => {
  it("TG-01 days are 86,400 seconds over 5 seconds per ledger, rounded up", () => {
    expect(resolveTarget({ kind: "days", text: "30" }, CEILING, NOW).ledgers).toBe(518_400);
    expect(resolveTarget({ kind: "days", text: "0.5" }, CEILING, NOW).ledgers).toBe(8640);
    // 86.4 seconds is 17.28 ledgers, rounded up. 1.1 days is exactly 19,008 ledgers.
    expect(resolveTarget({ kind: "days", text: "0.001" }, CEILING, NOW).ledgers).toBe(18);
    expect(resolveTarget({ kind: "days", text: "1.1" }, CEILING, NOW).ledgers).toBe(19_008);
  });

  it("TG-02 ledgers are taken as they are", () => {
    expect(resolveTarget({ kind: "ledgers", text: "1000" }, CEILING, NOW)).toMatchObject({ ledgers: 1000, requested: "ledgers 1000" });
  });

  it("TG-03 a date means midnight UTC at its start, rounded up to a ledger", () => {
    const ledgers = (now: string) => resolveTarget({ kind: "date", text: "2026-12-02" }, CEILING, new Date(now)).ledgers;
    expect(ledgers("2026-12-01T00:00:00.000Z")).toBe(17_280);
    // 86,399 seconds left is 17,279.8 ledgers, so it rounds up. Exactly 86,395 seconds is 17,279.
    expect(ledgers("2026-12-01T00:00:01.000Z")).toBe(17_280);
    expect(ledgers("2026-12-01T00:00:05.000Z")).toBe(17_279);
  });

  it("TG-04 refuses a target past the ceiling, and names the ceiling in ledgers and days", () => {
    const edge = resolveTarget({ kind: "ledgers", text: String(CEILING - 1) }, CEILING, NOW);
    expect(edge.ledgers).toBe(CEILING - 1);
    expect(() => resolveTarget({ kind: "ledgers", text: String(CEILING) }, CEILING, NOW)).toThrow(
      `at most ${CEILING - 1} ledgers (about 180 days)`,
    );
    expect(() => resolveTarget({ kind: "days", text: "181" }, CEILING, NOW)).toThrow("about 181 days");
  });

  it("TG-05 refuses a target of 0 or less, a past date, and text that is not a number", () => {
    expect(() => resolveTarget({ kind: "days", text: "0" }, CEILING, NOW)).toThrow("more than 0 ledgers");
    expect(() => resolveTarget({ kind: "ledgers", text: "0" }, CEILING, NOW)).toThrow("more than 0 ledgers");
    expect(() => resolveTarget({ kind: "days", text: "-3" }, CEILING, NOW)).toThrow("--target-days");
    expect(() => resolveTarget({ kind: "ledgers", text: "1e3" }, CEILING, NOW)).toThrow("--target-ledgers");
    expect(() => resolveTarget({ kind: "date", text: "2026-12-01" }, CEILING, NOW)).toThrow("not in the future");
    expect(() => resolveTarget({ kind: "date", text: "2026-11-30" }, CEILING, NOW)).toThrow("not in the future");
    expect(() => resolveTarget({ kind: "date", text: "2026-02-30" }, CEILING, NOW)).toThrow("real date");
    expect(() => resolveTarget({ kind: "date", text: "tomorrow" }, CEILING, NOW)).toThrow("real date");
  });
});

describe("skip within window", () => {
  it("SW-01 defaults to the smaller of one day and a tenth of the target, and to 0 for a date", () => {
    expect(resolveSkipWithin(undefined, 518_400, "days")).toBe(17_280);
    expect(resolveSkipWithin(undefined, 100_000, "ledgers")).toBe(10_000);
    expect(resolveSkipWithin(undefined, 10_000, "ledgers")).toBe(1000);
    expect(resolveSkipWithin(undefined, 1, "ledgers")).toBe(0);
    expect(resolveSkipWithin(undefined, 518_400, "date")).toBe(0);
  });

  it("SW-02 takes days, allows 0, and must be shorter than the target", () => {
    expect(resolveSkipWithin("0", 1000, "days")).toBe(0);
    expect(resolveSkipWithin("2", 518_400, "date")).toBe(34_560);
    expect(() => resolveSkipWithin("30", 518_400, "days")).toThrow("shorter than the target");
    expect(() => resolveSkipWithin("31", 518_400, "days")).toThrow("shorter than the target");
    expect(() => resolveSkipWithin("-1", 518_400, "days")).toThrow("--skip-within");
    expect(() => resolveSkipWithin("one", 518_400, "days")).toThrow("--skip-within");
  });
});

describe("state archival settings", () => {
  it("SA-01 reads the maximum and minimum TTL from the network config", async () => {
    const chain = createExtendChain({ keys: 1 });
    await expect(readStateArchival(chain.rpc)).resolves.toMatchObject({ maxEntryTtl: MAX_ENTRY_TTL, minPersistentTtl: MIN_PERSISTENT_TTL });
  });

  it("SA-02 stops when the setting is missing or the RPC fails, and never uses a default", async () => {
    expect(() => parseStateArchival([], 1)).toThrow(MissingConfigSettingError);
    const failing = { getLedgerEntries: async () => Promise.reject(new Error("socket hang up")) };
    await expect(readStateArchival(failing)).rejects.toThrow("socket hang up");
  });
});
