import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { xdr } from "@stellar/stellar-sdk";
import { contractDataKey, keyToBase64, validateScan } from "@ttl-radar/core";
import { beforeEach, describe, expect, it } from "vitest";
import { createChain, type Chain } from "../../core/test/helpers/chain-rpc.js";
import { runCli } from "../src/program.js";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "ttl-radar-scan-"));
});

interface Run {
  code: number;
  out: string;
  err: string;
}

async function cli(args: string[], chain: Chain, fetchImpl?: typeof fetch): Promise<Run> {
  let out = "";
  let err = "";
  const code = await runCli(args, {
    stdout: (t) => {
      out += t;
    },
    stderr: (t) => {
      err += t;
    },
    env: {},
    createRpc: () => chain.rpc,
    fetchImpl,
    now: () => new Date("2026-12-01T00:00:00.000Z"),
  });
  return { code, out, err };
}

function writeJson(name: string, value: unknown): string {
  const path = join(dir, name);
  writeFileSync(path, JSON.stringify(value));
  return path;
}

function dataKeyFile(chain: Chain, extra: Record<string, unknown> = {}): string {
  return writeJson("keys.json", {
    persistent: [...chain.dataKeys, ...chain.liveDataKeys].map((k) => ({ ledgerKey: keyToBase64(k) })),
    ...extra,
  });
}

const base = (chain: Chain): string[] => ["scan", chain.contractId, "--network", "testnet"];

describe("scan command", () => {
  it("SCN-01 prints the summary line, a table sorted by urgency and the notes", async () => {
    const chain = createChain({ archivedKeys: 3, liveKeys: 2 });
    const r = await cli([...base(chain), "--keys", dataKeyFile(chain)], chain);
    expect(r.code).toBe(0);
    // The chain returns TTL 0 for its archived entries and drops nothing live, so the probe confirms them.
    expect(r.out).toContain("Entries: 7. Live: 3. Archived: 4. Expired: 0. Missing: 0. TTL unknown: 0.");
    const lines = r.out.split("\n");
    const header = lines.findIndex((l) => l.startsWith("State"));
    expect(lines[header + 2]).toMatch(/^archived \[1\]/);
    expect(lines[lines.length - 4]).toBe("[1] RPC returned TTL 0, a restore simulation confirmed the entry is archived");
    expect(chain.sent).toHaveLength(0);
  });

  it("SCN-02 --json writes a file that validateScan accepts, and keeps the table on screen", async () => {
    const chain = createChain({ archivedKeys: 2, liveKeys: 1 });
    const path = join(dir, "scan.json");
    const r = await cli([...base(chain), "--keys", dataKeyFile(chain), "--json", path], chain);
    expect(r.code).toBe(0);
    expect(r.out).toContain("Entries:");
    const scan = validateScan(JSON.parse(readFileSync(path, "utf8")));
    expect(scan).toMatchObject({ schema: "ttl-radar/scan", version: 1, network: "testnet", keySources: ["key-file"] });
    expect(scan.entries.map((e) => e.state)).toEqual(["archived", "archived", "archived", "live", "live"]);
  });

  it("SCN-03 --json - writes only JSON to standard output and the table to standard error", async () => {
    const chain = createChain({ archivedKeys: 1 });
    const r = await cli([...base(chain), "--keys", dataKeyFile(chain), "--json", "-"], chain);
    expect(r.code).toBe(0);
    expect(validateScan(JSON.parse(r.out)).summary.entries).toBe(3);
    expect(r.err).toContain("Entries: 3.");
  });

  it("SCN-04 reads temporary keys and balances from the key file", async () => {
    const chain = createChain({ archivedKeys: 0 });
    const temp = contractDataKey(chain.contractId, xdr.ScVal.scvSymbol("T"), xdr.ContractDataDurability.temporary());
    const token = createChain({ archivedKeys: 0, contractSeed: 12 }).contractId;
    const file = writeJson("keys.json", { temporary: [{ ledgerKey: keyToBase64(temp) }], balances: [token] });
    const r = await cli([...base(chain), "--keys", file, "--json", "-"], chain);
    const scan = validateScan(JSON.parse(r.out));
    expect(scan.entries.find((e) => e.durability === "temporary")).toMatchObject({ kind: "data", state: "missing" });
    expect(scan.entries.find((e) => e.kind === "balance")).toMatchObject({ contract: token, state: "missing" });
  });

  it("SCN-05 combines the key file and the indexer without duplicates and lists both sources", async () => {
    const chain = createChain({ archivedKeys: 2, liveKeys: 0 });
    const [first, second] = chain.dataKeys;
    const keyFile = writeJson("keys.json", { persistent: [{ ledgerKey: keyToBase64(first!) }] });
    const seen: string[] = [];
    const fetchImpl = (async (url: string | URL | Request) => {
      seen.push(String(url));
      return new Response(
        JSON.stringify({ persistent: [{ ledgerKey: keyToBase64(first!) }, { ledgerKey: keyToBase64(second!) }] }),
        { status: 200 },
      );
    }) as typeof fetch;
    const r = await cli([...base(chain), "--keys", keyFile, "--keys-url", "https://indexer.example/k.json", "--json", "-"], chain, fetchImpl);
    expect(r.code).toBe(0);
    const scan = validateScan(JSON.parse(r.out));
    expect(scan.keySources).toEqual(["key-file", "indexer"]);
    expect(scan.entries.filter((e) => e.kind === "data")).toHaveLength(2);
    expect(seen).toEqual(["https://indexer.example/k.json"]);
  });

  it("SCN-06 refuses an http indexer and a key of another contract with exit code 1", async () => {
    const chain = createChain({ archivedKeys: 0 });
    const never = (async () => {
      throw new Error("must not be called");
    }) as typeof fetch;
    const http = await cli([...base(chain), "--keys-url", "http://indexer.example/k.json"], chain, never);
    expect(http.code).toBe(1);
    expect(http.err).toContain("must use https");
    const other = createChain({ archivedKeys: 1, contractSeed: 13 });
    const foreign = (async () =>
      new Response(JSON.stringify({ persistent: [{ ledgerKey: keyToBase64(other.dataKeys[0]!) }] }))) as typeof fetch;
    const r = await cli([...base(chain), "--keys-url", "https://indexer.example/k.json"], chain, foreign);
    expect(r.code).toBe(1);
    expect(r.err).toContain("another contract");
  });

  it("SCN-06a counts the instance key once when the key file and the indexer both list it", async () => {
    const chain = createChain({ archivedKeys: 0 });
    const inst = { xdr: xdr.ScVal.scvLedgerKeyContractInstance().toXDR("base64") };
    const keyFile = writeJson("keys.json", { persistent: [inst] });
    const fetchImpl = (async () => new Response(JSON.stringify({ persistent: [inst] }))) as typeof fetch;
    const r = await cli([...base(chain), "--keys", keyFile, "--keys-url", "https://indexer.example/k.json", "--json", "-"], chain, fetchImpl);
    const scan = validateScan(JSON.parse(r.out));
    expect(scan.entries.filter((e) => e.kind === "instance")).toHaveLength(1);
    expect(scan.entries).toHaveLength(2);
    expect(scan.summary.entries).toBe(2);
  });

  it("SCN-06b refuses merged sources that pass the key cap together", async () => {
    const chain = createChain({ archivedKeys: 0 });
    const names = (from: number, n: number) => Array.from({ length: n }, (_, i) => `K${from + i}`);
    const keyFile = writeJson("keys.json", { persistent: names(0, 60_000) });
    const fetchImpl = (async () => new Response(JSON.stringify({ persistent: names(60_000, 60_000) }))) as typeof fetch;
    const r = await cli([...base(chain), "--keys", keyFile, "--keys-url", "https://indexer.example/k.json"], chain, fetchImpl);
    expect(r.code).toBe(1);
    expect(r.err).toContain("120000 keys together, the limit is 100000");
  });

  it("SCN-07 --from-explorer adds the explorer keys as a source", async () => {
    const chain = createChain({ archivedKeys: 1 });
    const k = chain.dataKeys[0]!;
    const row = { owner: chain.contractId, durability: "persistent", key: k.contractData().key().toXDR("base64"), paging_token: "t1" };
    let page = 0;
    const fetchImpl = (async () =>
      new Response(JSON.stringify({ _embedded: { records: page++ === 0 ? [row] : [] } }))) as typeof fetch;
    const r = await cli([...base(chain), "--from-explorer", "--json", "-"], chain, fetchImpl);
    expect(r.code).toBe(0);
    const scan = validateScan(JSON.parse(r.out));
    expect(scan.keySources).toEqual(["stellar-expert"]);
    expect(scan.entries.filter((e) => e.kind === "data")).toHaveLength(1);
  });

  it("SCN-08 says so when no key source is given", async () => {
    const chain = createChain({ archivedKeys: 0 });
    const r = await cli([...base(chain), "--json", "-"], chain);
    expect(r.err).toContain("No key source given");
    expect(validateScan(JSON.parse(r.out)).keySources).toEqual(["contract-only"]);
  });

  it("SCN-09 redacts a secret-looking value in an error message", async () => {
    const chain = createChain({ archivedKeys: 0 });
    const secret = `S${"A".repeat(55)}`;
    const r = await cli([...base(chain), "--keys", writeJson("keys.json", { balances: [secret] })], chain);
    expect(r.code).toBe(1);
    expect(r.err).not.toContain(secret);
    expect(r.err).toContain("[redacted]");
  });

  it("SCN-10 requires --network", async () => {
    const chain = createChain({ archivedKeys: 0 });
    const r = await cli(["scan", chain.contractId], chain);
    expect(r.code).not.toBe(0);
  });
});

describe("plan with the scan key file lists", () => {
  it("SCN-11 temporary and balances do not change the plan output", async () => {
    const chain = createChain({ archivedKeys: 3 });
    const token = createChain({ archivedKeys: 0, contractSeed: 12 }).contractId;
    const temp = contractDataKey(chain.contractId, xdr.ScVal.scvSymbol("T"), xdr.ContractDataDurability.temporary());
    const plain = dataKeyFile(chain);
    const extended = writeJson("extended.json", {
      persistent: chain.dataKeys.map((k) => ({ ledgerKey: keyToBase64(k) })),
      temporary: [{ ledgerKey: keyToBase64(temp) }],
      balances: [token],
    });
    const a = await cli(["plan", chain.contractId, "--network", "testnet", "--keys", plain, "--show-keys"], chain);
    const b = await cli(["plan", chain.contractId, "--network", "testnet", "--keys", extended, "--show-keys"], chain);
    expect(a.code).toBe(0);
    expect(b.out).toBe(a.out);
    expect(a.err).toBe("");
    expect(b.err).toBe(
      "The key file has temporary or balances lists. plan restores persistent entries only and ignores them. Use scan to check them.\n",
    );
  });
});
