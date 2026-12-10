import {
  dedupeKeys,
  fetchExplorerKeys,
  fetchIndexerKeys,
  MAX_KEY_FILE_KEYS,
  formatScanTable,
  parseScanKeyFile,
  resolveNetwork,
  scanContract,
  scanToJson,
  type KeySource,
  type NetworkName,
  type ScanKeyFile,
} from "@ttl-radar/core";
import type { CliDeps } from "./deps.js";
import { readJsonFile, writeTextFile } from "./files.js";

export interface ScanOptions {
  network: string;
  rpcUrl?: string;
  keys?: string;
  keysUrl?: string;
  fromExplorer?: boolean;
  json?: string;
}

/** Reads every key source the user asked for and merges them without duplicates. */
export async function collectKeys(
  contractId: string,
  network: NetworkName,
  options: ScanOptions,
  deps: CliDeps,
): Promise<{ keys: ScanKeyFile; sources: KeySource[] }> {
  const parts: ScanKeyFile[] = [];
  const sources: KeySource[] = [];
  if (options.keys) {
    parts.push(parseScanKeyFile(readJsonFile(options.keys, "key file"), contractId));
    sources.push("key-file");
  }
  if (options.keysUrl) {
    parts.push(await fetchIndexerKeys(options.keysUrl, contractId, { fetchImpl: deps.fetchImpl }));
    sources.push("indexer");
  }
  if (options.fromExplorer) {
    const found = await fetchExplorerKeys(contractId, network, { fetchImpl: deps.fetchImpl });
    parts.push({ persistent: found.keys, temporary: [], balances: [] });
    sources.push("stellar-expert");
    deps.stderr(
      `StellarExpert: ${found.rowsRead} rows read, ${found.keys.length} persistent keys kept. The list may be incomplete and has no temporary entries.\n`,
    );
  }
  if (parts.length === 0) {
    deps.stderr("No key source given: only the instance and the contract code are checked. Add --keys, --keys-url or --from-explorer for data entries.\n");
    sources.push("contract-only");
  }
  const merged: ScanKeyFile = {
    persistent: dedupeKeys(parts.flatMap((p) => p.persistent)),
    temporary: dedupeKeys(parts.flatMap((p) => p.temporary)),
    balances: [...new Set(parts.flatMap((p) => p.balances))],
  };
  // Each source is capped on its own. The merged list gets the same cap, so the scan file always passes validateScan.
  const total = merged.persistent.length + merged.temporary.length + merged.balances.length;
  if (total > MAX_KEY_FILE_KEYS) {
    throw new Error(`the key sources list ${total} keys together, the limit is ${MAX_KEY_FILE_KEYS}. Scan with fewer sources or split the key list`);
  }
  return { keys: merged, sources };
}

/** Reads the TTL of a contract's entries and prints them by urgency. Reads the network, signs and sends nothing. */
export async function runScanCommand(contractId: string, options: ScanOptions, deps: CliDeps): Promise<number> {
  const net = resolveNetwork(options.network, options.rpcUrl);
  const { keys, sources } = await collectKeys(contractId, net.name, options, deps);
  const scan = await scanContract({
    rpc: deps.createRpc(net.rpcUrl),
    network: net.name,
    contractId,
    keys,
    keySources: sources,
    now: deps.now,
  });

  if (options.json === "-") {
    // Standard output holds only the JSON, so the summary goes to standard error.
    deps.stdout(scanToJson(scan));
    deps.stderr(`${formatScanTable(scan)}\n`);
    return 0;
  }
  deps.stdout(`${formatScanTable(scan)}\n`);
  if (options.json) {
    writeTextFile(options.json, scanToJson(scan), "scan file");
    deps.stderr(`Scan written to ${options.json}\n`);
  }
  return 0;
}
