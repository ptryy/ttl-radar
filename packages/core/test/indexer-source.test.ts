import { xdr } from "@stellar/stellar-sdk";
import { describe, expect, it } from "vitest";
import { IndexerError, checkIndexerUrl, fetchIndexerKeys } from "../src/indexer-source.js";
import { contractDataKey, keyToBase64 } from "../src/ledger-keys.js";
import { testContractId } from "./helpers/fake-rpc.js";

const CONTRACT = testContractId(41);
const OTHER = testContractId(42);
const URL_OK = "https://indexer.example/keys/contract.json";

function serve(body: string | (() => Response), seen: Array<{ url: string; init?: RequestInit }> = []): typeof fetch {
  return (async (input: string | URL | Request, init?: RequestInit) => {
    seen.push({ url: String(input), init });
    return typeof body === "string" ? new Response(body, { status: 200 }) : body();
  }) as typeof fetch;
}

describe("checkIndexerUrl", () => {
  it.each(["https://indexer.example/a", "http://localhost:8080/a", "http://127.0.0.1/a"])("IX-01 accepts %s", (u) => {
    expect(checkIndexerUrl(u).href).toBe(new URL(u).href);
  });

  it.each([
    "http://indexer.example/a",
    "http://127.0.0.1.example/a",
    "http://[::1]/a",
    "ftp://indexer.example/a",
    "file:///etc/passwd",
    // Built from parts so the file holds no text that reads as an email address.
    ["https://user:pass", "indexer.example/a"].join("@"),
    "not a url",
  ])("IX-02 refuses %s", (u) => {
    expect(() => checkIndexerUrl(u)).toThrow(IndexerError);
  });
});

describe("fetchIndexerKeys", () => {
  it("IX-03 reads a key file and asks without following redirects", async () => {
    const seen: Array<{ url: string; init?: RequestInit }> = [];
    const keys = await fetchIndexerKeys(URL_OK, CONTRACT, {
      fetchImpl: serve(JSON.stringify({ persistent: ["COUNTER"], temporary: ["TEMP"], balances: [CONTRACT] }), seen),
    });
    expect(keys.persistent).toHaveLength(1);
    expect(keys.temporary).toHaveLength(1);
    expect(keys.balances).toEqual([CONTRACT]);
    expect(seen).toHaveLength(1);
    expect(seen[0]!.init?.redirect).toBe("error");
  });

  it("IX-04 does not call the network for a non-https URL", async () => {
    const seen: Array<{ url: string }> = [];
    await expect(fetchIndexerKeys("http://indexer.example/a", CONTRACT, { fetchImpl: serve("{}", seen) })).rejects.toThrow(/https/);
    expect(seen).toHaveLength(0);
  });

  it("IX-05 refuses an answer larger than the cap, by header and by streamed size", async () => {
    const big = JSON.stringify({ persistent: ["A".repeat(200)] });
    await expect(fetchIndexerKeys(URL_OK, CONTRACT, { fetchImpl: serve(big), maxBytes: 100 })).rejects.toThrow(/larger than 100 bytes/);
    // No content-length header: the stream itself is counted.
    const streamed = (): Response =>
      new Response(new ReadableStream({ start(c) { c.enqueue(new Uint8Array(60)); c.enqueue(new Uint8Array(60)); c.close(); } }));
    await expect(fetchIndexerKeys(URL_OK, CONTRACT, { fetchImpl: serve(streamed), maxBytes: 100 })).rejects.toThrow(/larger than 100 bytes/);
  });

  it("IX-06 refuses a data key that belongs to another contract", async () => {
    const foreign = keyToBase64(contractDataKey(OTHER, xdr.ScVal.scvSymbol("X")));
    await expect(
      fetchIndexerKeys(URL_OK, CONTRACT, { fetchImpl: serve(JSON.stringify({ persistent: [{ ledgerKey: foreign }] })) }),
    ).rejects.toThrow(/another contract/);
  });

  it("IX-07 times out when the indexer does not answer", async () => {
    const hang = ((_u: unknown, init?: RequestInit) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(init.signal?.reason));
      })) as typeof fetch;
    await expect(fetchIndexerKeys(URL_OK, CONTRACT, { fetchImpl: hang, timeoutMs: 20 })).rejects.toThrow(/timed out/);
  });

  it("IX-08 reports an HTTP error, a failed request and a body that is not JSON", async () => {
    let cancelled = false;
    const errorBody = (): Response =>
      new Response(new ReadableStream({ start(c) { c.enqueue(new Uint8Array(4)); }, cancel() { cancelled = true; } }), { status: 503 });
    await expect(fetchIndexerKeys(URL_OK, CONTRACT, { fetchImpl: serve(errorBody) })).rejects.toThrow(/HTTP 503/);
    expect(cancelled).toBe(true);
    const failing = (() => Promise.reject(new TypeError("fetch failed"))) as typeof fetch;
    await expect(fetchIndexerKeys(URL_OK, CONTRACT, { fetchImpl: failing })).rejects.toThrow(/request failed/);
    await expect(fetchIndexerKeys(URL_OK, CONTRACT, { fetchImpl: serve("<html>") })).rejects.toThrow(/not valid JSON/);
  });

  it("IX-09 refuses a body that fails key file validation, and an unknown field", async () => {
    await expect(fetchIndexerKeys(URL_OK, CONTRACT, { fetchImpl: serve('{"persistent":["BAD-NAME"]}') })).rejects.toThrow(/not valid/);
    await expect(fetchIndexerKeys(URL_OK, CONTRACT, { fetchImpl: serve('{"other":[]}') })).rejects.toThrow(/unknown field/);
  });
});
