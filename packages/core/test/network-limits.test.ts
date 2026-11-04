import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { xdr, type rpc } from "@stellar/stellar-sdk";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { MissingConfigSettingError, parseNetworkLimits, readNetworkLimits } from "../src/network-limits.js";
import type { RpcLike } from "../src/types.js";

interface RawEntry {
  key: string;
  xdr: string;
  lastModifiedLedgerSeq: number;
  liveUntilLedgerSeq?: number;
}
interface Fixture {
  keys: string[];
  response: { result: { entries: RawEntry[]; latestLedger: number } };
}

const here = fileURLToPath(new URL(".", import.meta.url));
const loadFixture = (network: string): Fixture =>
  JSON.parse(readFileSync(join(here, "fixtures", `config-${network}.json`), "utf8")) as Fixture;

// Same decoding the SDK applies to a getLedgerEntries response.
function decode(fixture: Fixture): rpc.Api.GetLedgerEntriesResponse {
  const { entries, latestLedger } = fixture.response.result;
  return {
    latestLedger,
    entries: entries.map((e) => ({
      key: xdr.LedgerKey.fromXDR(e.key, "base64"),
      val: xdr.LedgerEntryData.fromXDR(e.xdr, "base64"),
      lastModifiedLedgerSeq: e.lastModifiedLedgerSeq,
      liveUntilLedgerSeq: e.liveUntilLedgerSeq,
    })),
  };
}

function fakeRpc(response: rpc.Api.GetLedgerEntriesResponse, calls: xdr.LedgerKey[][]): RpcLike {
  const getLedgerEntries = async (...keys: xdr.LedgerKey[]) => {
    calls.push(keys);
    return response;
  };
  return { getLedgerEntries } as unknown as RpcLike;
}

describe("network limits", () => {
  for (const [id, network] of [
    ["NL-01", "mainnet"],
    ["NL-02", "testnet"],
  ] as const) {
    it(`${id} reads every per-transaction limit from a recorded ${network} config`, async () => {
      const fixture = loadFixture(network);
      const calls: xdr.LedgerKey[][] = [];
      const limits = await readNetworkLimits(fakeRpc(decode(fixture), calls));

      expect(calls).toHaveLength(1);
      expect(calls[0]!.map((k) => k.toXDR("base64")).sort()).toEqual([...fixture.keys].sort());
      expect(limits.ledgerSeq).toBe(fixture.response.result.latestLedger);

      // Expected values are decoded independently from the raw XDR, not copied by hand.
      const settings = decode(fixture).entries.map((e) => e.val.configSetting());
      const pick = (name: string) => settings.find((s) => s.switch().name === name)!;
      const cost = pick("configSettingContractLedgerCostV0").contractLedgerCost();
      expect(limits).toEqual({
        txMaxDiskReadEntries: cost.txMaxDiskReadEntries(),
        txMaxDiskReadBytes: cost.txMaxDiskReadBytes(),
        txMaxWriteLedgerEntries: cost.txMaxWriteLedgerEntries(),
        txMaxWriteBytes: cost.txMaxWriteBytes(),
        txMaxFootprintEntries: pick("configSettingContractLedgerCostExtV0").contractLedgerCostExt().txMaxFootprintEntries(),
        txMaxSizeBytes: pick("configSettingContractBandwidthV0").contractBandwidth().txMaxSizeBytes(),
        contractDataEntrySizeBytes: pick("configSettingContractDataEntrySizeBytes").contractDataEntrySizeBytes(),
        ledgerSeq: fixture.response.result.latestLedger,
      });
      for (const value of Object.values(limits)) expect(value).toBeGreaterThan(0);
    });
  }

  it("NL-03 names the missing config setting and uses no default", async () => {
    const full = decode(loadFixture("mainnet"));
    for (const missing of [
      "configSettingContractLedgerCostV0",
      "configSettingContractLedgerCostExtV0",
      "configSettingContractBandwidthV0",
      "configSettingContractDataEntrySizeBytes",
    ]) {
      const entries = full.entries.filter((e) => e.val.configSetting().switch().name !== missing);
      expect(entries).toHaveLength(full.entries.length - 1);
      expect(() => parseNetworkLimits(entries, full.latestLedger)).toThrow(MissingConfigSettingError);
      expect(() => parseNetworkLimits(entries, full.latestLedger)).toThrow(missing);
      await expect(readNetworkLimits(fakeRpc({ ...full, entries }, []))).rejects.toMatchObject({
        name: "MissingConfigSettingError",
        setting: missing,
      });
    }
  });

  it("NL-03 rejects an empty response and a failing RPC", async () => {
    expect(() => parseNetworkLimits([], 1)).toThrow(MissingConfigSettingError);
    const failing = { getLedgerEntries: async () => Promise.reject(new Error("socket hang up")) };
    await expect(readNetworkLimits(failing as unknown as RpcLike)).rejects.toThrow("socket hang up");
  });
});

// Documented limits, plus every number decoded from the recorded configs, so a new recording
// adds its own values to the scan.
function recordedLimitValues(): number[] {
  return ["mainnet", "testnet"].flatMap((network) => {
    const limits = parseNetworkLimits(decode(loadFixture(network)).entries, 1);
    return Object.entries(limits)
      .filter(([name]) => name !== "ledgerSeq")
      .map(([, value]) => value);
  });
}
const BANNED_LIMITS = new Set([200, 132096, 200000, 400, 65536, ...recordedLimitValues()]);

/** Numeric literals in TypeScript source whose value is one of the known limits. */
function limitLiterals(fileName: string, text: string): string[] {
  const source = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true);
  const found: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isNumericLiteral(node) || ts.isBigIntLiteral(node)) {
      const value = Number(node.getText(source).replace(/_/g, "").replace(/n$/, ""));
      if (BANNED_LIMITS.has(value)) {
        const { line } = source.getLineAndCharacterOfPosition(node.getStart(source));
        found.push(`${fileName}:${line + 1} ${node.getText(source)}`);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

function tsFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((d) =>
    d.isDirectory() ? tsFiles(join(dir, d.name)) : d.name.endsWith(".ts") ? [join(dir, d.name)] : [],
  );
}

describe("source scan", () => {
  it("NL-04 the scanner catches limit numbers in any notation and ignores strings", () => {
    const sample = 'const a = 200; const b = 132_096; const c = 0x10000; const d = 2e5; const e = "400";';
    expect(limitLiterals("sample.ts", sample)).toHaveLength(4);
  });

  it("NL-04 the banned set follows the recorded configs", () => {
    for (const value of recordedLimitValues()) expect(BANNED_LIMITS.has(value)).toBe(true);
    expect(BANNED_LIMITS.size).toBeGreaterThanOrEqual(5);
  });

  it("NL-04 no file under packages/*/src holds a limit number as a literal", () => {
    const packagesDir = join(here, "..", "..");
    const files = readdirSync(packagesDir, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .flatMap((d) => tsFiles(join(packagesDir, d.name, "src")));
    expect(files.length).toBeGreaterThan(0);
    const hits = files.flatMap((file) => limitLiterals(file, readFileSync(file, "utf8")));
    expect(hits).toEqual([]);
  });
});
