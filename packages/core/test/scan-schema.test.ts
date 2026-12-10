import { readFileSync } from "node:fs";
import { Networks, xdr } from "@stellar/stellar-sdk";
import { describe, expect, it } from "vitest";
import { contractDataKey, instanceKey, keyToBase64 } from "../src/ledger-keys.js";
import { ScanValidationError, validateScan } from "../src/scan-schema.js";
import { formatScanTable, scanToJson } from "../src/scan-format.js";
import { KEY_SOURCES, SCAN_DURABILITIES, SCAN_KINDS, SCAN_STATES, type ScanResult } from "../src/scan-types.js";
import { scanContract } from "../src/scanner.js";
import { contractDataEntry, createFakeRpc, instanceEntry, testContractId, type FakeEntry } from "./helpers/fake-rpc.js";

const CONTRACT = testContractId(51);
const schema = JSON.parse(readFileSync(new URL("../../../docs/scan-schema.json", import.meta.url), "utf8")) as {
  required: string[];
  properties: Record<string, { enum?: string[] }>;
  $defs: { entry: { required: string[]; properties: Record<string, { enum?: string[] }> } };
};

type Loose = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any -- tests edit JSON of any shape

/** A scan with a live instance, a live data key, an expired temporary key and a missing code entry. */
async function sampleScan(): Promise<ScanResult> {
  const entries = new Map<string, FakeEntry>();
  entries.set(keyToBase64(instanceKey(CONTRACT)), { data: instanceEntry(CONTRACT, Buffer.alloc(32, 3)), liveUntil: 6000 });
  const live = contractDataKey(CONTRACT, xdr.ScVal.scvSymbol("A"));
  const gone = contractDataKey(CONTRACT, xdr.ScVal.scvSymbol("B"), xdr.ContractDataDurability.temporary());
  entries.set(keyToBase64(live), { data: contractDataEntry(live), liveUntil: 6000 });
  entries.set(keyToBase64(gone), { data: contractDataEntry(gone), liveUntil: 10 });
  const fake = createFakeRpc({ latestLedger: 5000, passphrase: Networks.TESTNET, entries });
  return scanContract({
    rpc: fake.rpc,
    network: "testnet",
    contractId: CONTRACT,
    keys: { persistent: [live], temporary: [gone], balances: [] },
    keySources: ["key-file"],
    now: () => new Date("2026-12-01T00:00:00.000Z"),
  });
}

describe("scan JSON", () => {
  it("SS-01 the output passes validateScan and round-trips through JSON", async () => {
    const scan = await sampleScan();
    expect(validateScan(JSON.parse(scanToJson(scan)))).toEqual(scan);
    expect(scan.summary).toMatchObject({ entries: 4, live: 2, expired: 1, missing: 1 });
  });

  it("SS-02 every required field of the schema file is produced, and no field is outside the schema", async () => {
    const scan = (await sampleScan()) as unknown as Loose;
    for (const field of schema.required) expect(scan).toHaveProperty(field);
    expect(Object.keys(scan).sort()).toEqual(Object.keys(schema.properties).sort());
    for (const e of scan.entries as Loose[]) {
      for (const field of schema.$defs.entry.required) expect(e).toHaveProperty(field);
      for (const field of Object.keys(e)) expect(Object.keys(schema.$defs.entry.properties)).toContain(field);
    }
  });

  it("SS-03 the enums in the schema file match the exported lists", () => {
    const entry = schema.$defs.entry.properties;
    expect(entry.kind?.enum).toEqual([...SCAN_KINDS]);
    expect(entry.durability?.enum).toEqual([...SCAN_DURABILITIES]);
    expect(entry.state?.enum).toEqual([...SCAN_STATES]);
    expect(schema.properties.keySources).toMatchObject({ items: { enum: [...KEY_SOURCES] } });
  });

  it("SS-04 the table has a summary line with a count for every state and a short key", async () => {
    const text = formatScanTable(await sampleScan());
    expect(text).toContain("Entries: 4. Live: 2. Archived: 0. Expired: 1. Missing: 1. TTL unknown: 0.");
    expect(text).toMatch(/\.\.\./);
    expect(text).toContain("Nothing was signed or sent.");
  });
});

describe("table key column", () => {
  it("SS-08 shows a different short key for each data entry of one contract", async () => {
    const scan = await sampleScan();
    const keyColumn = formatScanTable(scan)
      .split("\n")
      .filter((l) => /^(live|expired|missing)\s/.test(l))
      .map((l) => l.trim().split(/\s{2,}/).slice(-2)[0]);
    expect(new Set(keyColumn).size).toBe(keyColumn.length);
  });
});

describe("validateScan", () => {
  const mutate = async (change: (s: Loose) => void): Promise<unknown> => {
    const copy = JSON.parse(scanToJson(await sampleScan())) as Loose;
    change(copy);
    return copy;
  };

  it.each<[string, (s: Loose) => void, RegExp]>([
    ["a wrong schema id", (s) => (s.schema = "other"), /schema/],
    ["a newer version", (s) => (s.version = 2), /version/],
    ["another ledger time", (s) => (s.ledgerSeconds = 6), /ledgerSeconds/],
    ["an unknown network", (s) => (s.network = "devnet"), /network/],
    ["a bad contract ID", (s) => (s.contractId = "CBAD"), /contractId/],
    ["a bad date", (s) => (s.scannedAt = "yesterday"), /scannedAt/],
    ["no key sources", (s) => (s.keySources = []), /keySources/],
    ["an unknown key source", (s) => (s.keySources = ["web"]), /keySources\[0\]/],
    ["an unknown state", (s) => (s.entries[0].state = "dead"), /state/],
    ["a key that is not XDR", (s) => (s.entries[0].key = "AAAA"), /key/],
    ["a summary that does not match", (s) => (s.summary.live = 9), /summary.live/],
    ["an expired persistent entry", (s) => ((s.entries[0].state = "expired"), (s.entries[0].durability = "persistent")), /expired/],
    ["a missing entry with a TTL", (s) => ((s.entries[0].state = "missing"), (s.entries[0].liveUntilLedgerSeq = 5)), /missing/],
    ["ttlDays without ttlLedgers", (s) => (s.entries[0].ttlLedgers = null), /both/],
    ["a repeated key source", (s) => (s.keySources = ["key-file", "key-file"]), /keySources/],
    ["the same entry key twice", (s) => (s.entries[1].key = s.entries[0].key), /listed twice/],
    ["entries that are not a list", (s) => (s.entries = {}), /entries/],
  ])("SS-05 rejects %s", async (_label, change, pattern) => {
    const bad = await mutate(change);
    expect(() => validateScan(bad)).toThrow(pattern);
  });

  it("SS-06 rejects a value that is not an object, with a ScanValidationError", () => {
    expect(() => validateScan(null)).toThrow(ScanValidationError);
    expect(() => validateScan([])).toThrow(ScanValidationError);
  });

  it("SS-07 returns only the known fields", async () => {
    const out = validateScan(await mutate((s) => ((s.extra = 1), (s.entries[0].extra = 1))));
    expect(out).not.toHaveProperty("extra");
    expect(out.entries[0]).not.toHaveProperty("extra");
  });
});
