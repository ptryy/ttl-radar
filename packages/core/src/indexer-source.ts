// Reads a key file from an external indexer. The indexer is untrusted: the URL is checked,
// the request has a timeout and a size cap, and the body goes through the same validation as a
// key file on disk, so a key of another contract is refused.
import { parseScanKeyFile, type ScanKeyFile } from "./key-file.js";

export const INDEXER_TIMEOUT_MS = 10_000;
export const INDEXER_MAX_BYTES = 5 * 1024 * 1024;

export interface IndexerOptions {
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  maxBytes?: number;
}

export class IndexerError extends Error {
  override name = "IndexerError";
}

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1"]);

/** https only. Plain http is allowed for a local indexer. Returns the parsed URL. */
export function checkIndexerUrl(raw: string): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new IndexerError("the indexer URL is not a valid URL");
  }
  const local = url.protocol === "http:" && LOCAL_HOSTS.has(url.hostname);
  if (url.protocol !== "https:" && !local) {
    throw new IndexerError("the indexer URL must use https (http is allowed only for localhost and 127.0.0.1)");
  }
  if (url.username !== "" || url.password !== "") {
    throw new IndexerError("the indexer URL must not contain a user name or password");
  }
  return url;
}

async function readCapped(res: Response, maxBytes: number): Promise<string> {
  const declared = Number(res.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > maxBytes) {
    await res.body?.cancel();
    throw new IndexerError(`the indexer answer is larger than ${maxBytes} bytes`);
  }
  if (!res.body) return "";
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) {
      await reader.cancel();
      throw new IndexerError(`the indexer answer is larger than ${maxBytes} bytes`);
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

/**
 * Fetches `url` and parses the body as a key file for the contract.
 * Redirects are refused, so an https address cannot hand the request to another host or to plain http.
 */
export async function fetchIndexerKeys(url: string, contractId: string, options: IndexerOptions = {}): Promise<ScanKeyFile> {
  const target = checkIndexerUrl(url);
  const fetchImpl = options.fetchImpl ?? fetch;
  const maxBytes = options.maxBytes ?? INDEXER_MAX_BYTES;
  const signal = AbortSignal.timeout(options.timeoutMs ?? INDEXER_TIMEOUT_MS);
  let text: string;
  try {
    const res = await fetchImpl(target, { headers: { accept: "application/json" }, redirect: "error", signal });
    if (!res.ok) {
      await res.body?.cancel();
      throw new IndexerError(`the indexer answered HTTP ${res.status}`);
    }
    text = await readCapped(res, maxBytes);
  } catch (err) {
    if (err instanceof IndexerError) throw err;
    const name = err instanceof Error ? err.name : "";
    throw new IndexerError(name === "TimeoutError" || name === "AbortError" ? "the indexer request timed out" : "the indexer request failed");
  }
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    throw new IndexerError("the indexer answer is not valid JSON");
  }
  try {
    return parseScanKeyFile(json, contractId);
  } catch (err) {
    throw new IndexerError(`the indexer key list is not valid: ${err instanceof Error ? err.message : "unknown error"}`);
  }
}
