// Collects contract data keys from the StellarExpert contract-state API.
// Every row is untrusted: only the key is used, and it is rebuilt from this contract ID.
// TTL, value and expiry fields from the explorer are ignored, state always comes from the RPC.
import { xdr } from "@stellar/stellar-sdk";
import { assertContractId, contractDataKey, dedupeKeys } from "./ledger-keys.js";
import { NETWORKS } from "./network-presets.js";
import type { NetworkName } from "./types.js";

export const EXPLORER_DEFAULT_MAX_ROWS = 20_000;
export const EXPLORER_DEFAULT_PAGE_LIMIT = 100;
export const EXPLORER_REQUEST_TIMEOUT_MS = 15_000;
/** Retries of one request answered with HTTP 429, and the longest wait between two tries. */
export const EXPLORER_RATE_LIMIT_RETRIES = 3;
export const EXPLORER_MAX_RETRY_WAIT_MS = 30_000;

export interface ExplorerKeysOptions {
  fetchImpl?: typeof fetch;
  /** Rows read before the run stops with an error. Default EXPLORER_DEFAULT_MAX_ROWS. */
  maxRows?: number;
  /** API base such as https://api.stellar.expert/explorer/testnet. Default from the network preset. */
  baseUrl?: string;
  /** Rows asked for per request. The server may return fewer. */
  pageLimit?: number;
}

export interface ExplorerKeysResult {
  /** Persistent contract data keys of the contract, without duplicates. */
  keys: xdr.LedgerKey[];
  rowsRead: number;
  dropped: { notPersistent: number; otherContract: number; invalid: number };
}

/** StellarExpert could not be read. The key file is the fallback. */
export class ExplorerUnavailableError extends Error {
  constructor(reason: string) {
    super(`StellarExpert is not available (${reason}). Pass the contract keys with --keys keys.json instead.`);
    this.name = "ExplorerUnavailableError";
  }
}

export class ExplorerRowLimitError extends Error {
  constructor(readonly maxRows: number) {
    super(`StellarExpert returned more than ${maxRows} rows. Pass the contract keys with --keys keys.json instead.`);
    this.name = "ExplorerRowLimitError";
  }
}

function assertPositiveInt(value: number, what: string): number {
  if (!Number.isSafeInteger(value) || value < 1) throw new Error(`${what} must be a positive integer`);
  return value;
}

/** Wait before retrying a rate-limited request: Retry-After when given, else a doubling backoff. */
function retryDelayMs(res: Response, attempt: number): number {
  const raw = res.headers.get("retry-after");
  const seconds = raw === null || raw.trim() === "" ? Number.NaN : Number(raw);
  const ms = Number.isFinite(seconds) && seconds >= 0 ? seconds * 1000 : 2000 * 2 ** attempt;
  return Math.min(ms, EXPLORER_MAX_RETRY_WAIT_MS);
}

async function request(fetchImpl: typeof fetch, url: string): Promise<Response> {
  for (let attempt = 0; ; attempt += 1) {
    let res: Response;
    try {
      res = await fetchImpl(url, {
        headers: { accept: "application/json" },
        signal: AbortSignal.timeout(EXPLORER_REQUEST_TIMEOUT_MS),
      });
    } catch (err) {
      const name = err instanceof Error ? err.name : "";
      const reason = name === "TimeoutError" || name === "AbortError" ? "request timed out" : "request failed";
      throw new ExplorerUnavailableError(reason);
    }
    // StellarExpert sits behind a rate limiter that answers 429 to a burst of page requests.
    if (res.status !== 429 || attempt >= EXPLORER_RATE_LIMIT_RETRIES) return res;
    await res.body?.cancel();
    await new Promise((resolve) => setTimeout(resolve, retryDelayMs(res, attempt)));
  }
}

async function fetchPage(fetchImpl: typeof fetch, url: string): Promise<unknown[]> {
  const res = await request(fetchImpl, url);
  if (!res.ok) throw new ExplorerUnavailableError(`HTTP ${res.status}`);
  let body: unknown;
  try {
    body = await res.json();
  } catch {
    throw new ExplorerUnavailableError("response is not JSON");
  }
  const records = (body as { _embedded?: { records?: unknown } } | null)?._embedded?.records;
  if (!Array.isArray(records)) throw new ExplorerUnavailableError("response has no record list");
  return records;
}

type RowResult = { kind: "key"; key: xdr.LedgerKey } | { kind: keyof ExplorerKeysResult["dropped"] };

function readRow(row: unknown, contractId: string): RowResult {
  if (typeof row !== "object" || row === null) return { kind: "invalid" };
  const { owner, durability, key } = row as Record<string, unknown>;
  if (typeof owner !== "string" || typeof durability !== "string" || typeof key !== "string") {
    return { kind: "invalid" };
  }
  if (owner !== contractId) return { kind: "otherContract" };
  if (durability !== "persistent") return { kind: "notPersistent" };
  let scVal: xdr.ScVal;
  try {
    scVal = xdr.ScVal.fromXDR(key, "base64");
  } catch {
    return { kind: "invalid" };
  }
  if (scVal.toXDR("base64") !== key) return { kind: "invalid" };
  if (scVal.switch().value === xdr.ScValType.scvLedgerKeyContractInstance().value) return { kind: "notPersistent" };
  return { kind: "key", key: contractDataKey(contractId, scVal) };
}

function pagingToken(row: unknown): string | undefined {
  const token = (row as { paging_token?: unknown } | null)?.paging_token;
  return typeof token === "string" && token.length > 0 ? token : undefined;
}

/**
 * Lists the persistent data keys of a contract from StellarExpert, page by page.
 * The instance key is not returned here, the caller adds it from the contract ID.
 */
export async function fetchExplorerKeys(
  contractId: string,
  network: NetworkName,
  options: ExplorerKeysOptions = {},
): Promise<ExplorerKeysResult> {
  assertContractId(contractId);
  const preset = NETWORKS[network];
  if (!preset) throw new Error(`unknown network ${JSON.stringify(network)}`);
  const fetchImpl = options.fetchImpl ?? fetch;
  const maxRows = assertPositiveInt(options.maxRows ?? EXPLORER_DEFAULT_MAX_ROWS, "maxRows");
  const pageLimit = assertPositiveInt(options.pageLimit ?? EXPLORER_DEFAULT_PAGE_LIMIT, "pageLimit");
  const base = (options.baseUrl ?? preset.explorerApiBase).replace(/\/+$/, "");

  const result: ExplorerKeysResult = {
    keys: [],
    rowsRead: 0,
    dropped: { notPersistent: 0, otherContract: 0, invalid: 0 },
  };
  let cursor: string | undefined;
  for (;;) {
    const params = new URLSearchParams({ order: "asc", limit: String(pageLimit), durability: "persistent" });
    if (cursor !== undefined) params.set("cursor", cursor);
    const rows = await fetchPage(fetchImpl, `${base}/contract-state/${contractId}?${params.toString()}`);
    if (rows.length === 0) break;
    result.rowsRead += rows.length;
    if (result.rowsRead > maxRows) throw new ExplorerRowLimitError(maxRows);
    for (const row of rows) {
      const read = readRow(row, contractId);
      if (read.kind === "key") result.keys.push(read.key);
      else result.dropped[read.kind] += 1;
    }
    const next = pagingToken(rows[rows.length - 1]);
    if (next === undefined) throw new ExplorerUnavailableError("a row has no paging token");
    if (next === cursor) throw new ExplorerUnavailableError("the paging cursor did not move");
    cursor = next;
  }
  result.keys = dedupeKeys(result.keys);
  return result;
}
