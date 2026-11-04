import { describe, expect, it } from "vitest";
import { Networks, xdr } from "@stellar/stellar-sdk";
import {
  EXPLORER_RATE_LIMIT_RETRIES,
  ExplorerRowLimitError,
  ExplorerUnavailableError,
  fetchExplorerKeys,
} from "../src/explorer-source.js";
import { contractDataKey, keyToBase64 } from "../src/ledger-keys.js";
import { NETWORKS, resolveNetwork } from "../src/network-presets.js";
import { testContractId } from "./helpers/fake-rpc.js";

const CONTRACT = testContractId(4);
const OTHER = testContractId(5);
const BASE = "https://explorer.test/explorer/testnet";

type Row = Record<string, unknown>;

function itemKey(i: number): xdr.ScVal {
  return xdr.ScVal.scvVec([xdr.ScVal.scvSymbol("Item"), xdr.ScVal.scvU32(i)]);
}

function row(i: number, overrides: Row = {}): Row {
  return {
    key: itemKey(i).toXDR("base64"),
    keyHash: `hash${String(i).padStart(6, "0")}`,
    owner: CONTRACT,
    value: "AAAAAQ==",
    durability: "persistent",
    ttl: 1,
    expired: true,
    updated: 1793285245,
    paging_token: `token${String(i).padStart(6, "0")}`,
    ...overrides,
  };
}

/** Serves rows the way the contract-state endpoint does: ordered, cursor after paging_token. */
function fakeExplorer(rows: Row[]) {
  const urls: URL[] = [];
  const fetchImpl = (async (input: string | URL | Request) => {
    const url = new URL(String(input));
    urls.push(url);
    const limit = Number(url.searchParams.get("limit"));
    const cursor = url.searchParams.get("cursor");
    const start = cursor === null ? 0 : rows.findIndex((r) => r.paging_token === cursor) + 1;
    const records = rows.slice(start, start + limit);
    return new Response(JSON.stringify({ _links: {}, _embedded: { records } }), { status: 200 });
  }) as typeof fetch;
  return { fetchImpl, urls };
}

describe("fetchExplorerKeys", () => {
  it("EX-01 keeps only persistent keys from a page of mixed entries", async () => {
    const rows = [
      row(0),
      row(1, { durability: "temporary" }),
      row(2),
      row(3, { durability: "instance", key: xdr.ScVal.scvLedgerKeyContractInstance().toXDR("base64") }),
    ];
    const { fetchImpl } = fakeExplorer(rows);
    const result = await fetchExplorerKeys(CONTRACT, "testnet", { fetchImpl, baseUrl: BASE });
    expect(result.keys.map(keyToBase64)).toEqual(
      [0, 2].map((i) => keyToBase64(contractDataKey(CONTRACT, itemKey(i)))),
    );
    expect(result.rowsRead).toBe(4);
    expect(result.dropped).toEqual({ notPersistent: 2, otherContract: 0, invalid: 0 });
  });

  it("EX-01 pages with the cursor until an empty page and asks for persistent rows", async () => {
    const rows = Array.from({ length: 7 }, (_, i) => row(i));
    const { fetchImpl, urls } = fakeExplorer(rows);
    const result = await fetchExplorerKeys(CONTRACT, "testnet", { fetchImpl, baseUrl: `${BASE}/`, pageLimit: 3 });
    expect(result.keys).toHaveLength(7);
    expect(urls).toHaveLength(4);
    expect(urls[0]?.pathname).toBe(`/explorer/testnet/contract-state/${CONTRACT}`);
    expect(urls[0]?.searchParams.get("durability")).toBe("persistent");
    expect(urls[0]?.searchParams.get("order")).toBe("asc");
    expect(urls[0]?.searchParams.has("cursor")).toBe(false);
    expect(urls[1]?.searchParams.get("cursor")).toBe("token000002");
  });

  it("EX-01 uses the StellarExpert base of the network by default", async () => {
    const { fetchImpl, urls } = fakeExplorer([]);
    await fetchExplorerKeys(CONTRACT, "mainnet", { fetchImpl });
    expect(urls[0]?.href.startsWith(`https://api.stellar.expert/explorer/public/contract-state/${CONTRACT}?`)).toBe(true);
  });

  it("EX-02 drops rows of another contract and rows with bad XDR or fields", async () => {
    const rows = [
      row(0),
      row(1, { owner: OTHER }),
      row(2, { key: "AAAA/w==" }),
      row(3, { key: "!!!" }),
      row(4, { key: 7 }),
      row(5, { owner: undefined }),
      row(0, { paging_token: "token-dup" }),
    ];
    const { fetchImpl } = fakeExplorer(rows);
    const result = await fetchExplorerKeys(CONTRACT, "testnet", { fetchImpl, baseUrl: BASE });
    expect(result.keys.map(keyToBase64)).toEqual([keyToBase64(contractDataKey(CONTRACT, itemKey(0)))]);
    expect(result.dropped).toEqual({ notPersistent: 0, otherContract: 1, invalid: 4 });
  });

  it("EX-02 never uses explorer TTL data: keys are the same whatever the ttl and expired fields say", async () => {
    const a = await fetchExplorerKeys(CONTRACT, "testnet", { fetchImpl: fakeExplorer([row(0, { ttl: 1, expired: true })]).fetchImpl, baseUrl: BASE });
    const b = await fetchExplorerKeys(CONTRACT, "testnet", { fetchImpl: fakeExplorer([row(0, { ttl: 9e9, expired: false })]).fetchImpl, baseUrl: BASE });
    expect(Object.keys(a).sort()).toEqual(["dropped", "keys", "rowsRead"]);
    expect(a.keys.map(keyToBase64)).toEqual(b.keys.map(keyToBase64));
  });

  it("EX-02 stops with an error past the row cap", async () => {
    const rows = Array.from({ length: 6 }, (_, i) => row(i));
    const { fetchImpl } = fakeExplorer(rows);
    await expect(fetchExplorerKeys(CONTRACT, "testnet", { fetchImpl, baseUrl: BASE, maxRows: 5, pageLimit: 2 })).rejects.toBeInstanceOf(
      ExplorerRowLimitError,
    );
    const ok = await fetchExplorerKeys(CONTRACT, "testnet", { fetchImpl, baseUrl: BASE, maxRows: 6, pageLimit: 2 });
    expect(ok.keys).toHaveLength(6);
  });

  it("EX-02 stops when the cursor does not move or a row has no paging token", async () => {
    const stuck = (async () =>
      new Response(JSON.stringify({ _embedded: { records: [row(0)] } }), { status: 200 })) as typeof fetch;
    await expect(fetchExplorerKeys(CONTRACT, "testnet", { fetchImpl: stuck, baseUrl: BASE })).rejects.toThrow(/did not move/);
    const { fetchImpl } = fakeExplorer([row(0, { paging_token: undefined })]);
    await expect(fetchExplorerKeys(CONTRACT, "testnet", { fetchImpl, baseUrl: BASE })).rejects.toThrow(/paging token/);
  });

  it.each([
    ["HTTP 503", async () => new Response("down", { status: 503 })],
    ["a network error", async () => Promise.reject(new TypeError("fetch failed"))],
    ["a timeout", async () => Promise.reject(Object.assign(new Error("timed out"), { name: "TimeoutError" }))],
    ["a body that is not JSON", async () => new Response("<html>", { status: 200 })],
    ["a body without records", async () => new Response(JSON.stringify({ error: "x" }), { status: 200 })],
  ])("EX-03 on %s throws an error that suggests the key file", async (_label, impl) => {
    const promise = fetchExplorerKeys(CONTRACT, "testnet", { fetchImpl: impl as typeof fetch, baseUrl: BASE });
    await expect(promise).rejects.toBeInstanceOf(ExplorerUnavailableError);
    await expect(promise).rejects.toThrow(/--keys/);
  });

  it("EX-03 retries a rate-limited page, then gives up with an error that suggests the key file", async () => {
    let calls = 0;
    const limited = (status: number) => new Response("slow down", { status, headers: { "retry-after": "0" } });
    const once = (async () => (calls++ === 0 ? limited(429) : new Response(JSON.stringify({ _embedded: { records: [] } })))) as typeof fetch;
    await expect(fetchExplorerKeys(CONTRACT, "testnet", { fetchImpl: once, baseUrl: BASE })).resolves.toMatchObject({ rowsRead: 0 });
    expect(calls).toBe(2);
    calls = 0;
    const always = (async () => (calls++, limited(429))) as typeof fetch;
    await expect(fetchExplorerKeys(CONTRACT, "testnet", { fetchImpl: always, baseUrl: BASE })).rejects.toThrow(/HTTP 429.*--keys/);
    expect(calls).toBe(EXPLORER_RATE_LIMIT_RETRIES + 1);
  });

  it("rejects an invalid contract ID and bad options before any request", async () => {
    const { fetchImpl, urls } = fakeExplorer([]);
    await expect(fetchExplorerKeys("CBAD", "testnet", { fetchImpl })).rejects.toThrow(/invalid contract ID/);
    await expect(fetchExplorerKeys(CONTRACT, "testnet", { fetchImpl, maxRows: 0 })).rejects.toThrow(/maxRows/);
    await expect(fetchExplorerKeys(CONTRACT, "testnet", { fetchImpl, pageLimit: 1.5 })).rejects.toThrow(/pageLimit/);
    expect(urls).toHaveLength(0);
  });
});

describe("network presets", () => {
  it("resolves the presets with the SDK passphrases", () => {
    expect(resolveNetwork("mainnet")).toEqual({ name: "mainnet", ...NETWORKS.mainnet });
    expect(resolveNetwork("testnet").passphrase).toBe(Networks.TESTNET);
    expect(NETWORKS.mainnet.passphrase).toBe(Networks.PUBLIC);
  });

  it("accepts an https RPC URL and plain http only for a local node", () => {
    expect(resolveNetwork("testnet", "https://rpc.example.org/soroban").rpcUrl).toBe("https://rpc.example.org/soroban");
    expect(resolveNetwork("testnet", "http://localhost:8000").rpcUrl).toBe("http://localhost:8000");
    expect(resolveNetwork("testnet", "http://127.0.0.1:8000/rpc").rpcUrl).toBe("http://127.0.0.1:8000/rpc");
  });

  it.each([["http://rpc.example.org"], ["ftp://localhost"], ["not a url"], ["http://localhost.evil.org"]])(
    "rejects the RPC URL %s",
    (url) => {
      expect(() => resolveNetwork("testnet", url)).toThrow(/RPC URL/);
    },
  );

  it("rejects an unknown network name", () => {
    expect(() => resolveNetwork("futurenet")).toThrow(/unknown network/);
    expect(() => resolveNetwork("toString")).toThrow(/unknown network/);
  });
});
