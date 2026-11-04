#!/usr/bin/env node
/* global process, console, fetch, URL */
// Records the raw getLedgerEntries response for the config settings the limit
// engine needs, so unit tests can decode real network data offline.
// Usage: node scripts/record-network-config.mjs [mainnet|testnet ...]
import { createRequire } from "node:module";
import { writeFile } from "node:fs/promises";

// The SDK is a dependency of the core package, not of the workspace root.
const require = createRequire(new URL("../packages/core/package.json", import.meta.url));
const { xdr } = require("@stellar/stellar-sdk");

const RPC_URLS = {
  mainnet: "https://mainnet.sorobanrpc.com",
  testnet: "https://soroban-testnet.stellar.org",
};

// Keep in sync with the settings read in packages/core/src/network-limits.ts.
const SETTING_IDS = [
  xdr.ConfigSettingId.configSettingContractLedgerCostV0(),
  xdr.ConfigSettingId.configSettingContractLedgerCostExtV0(),
  xdr.ConfigSettingId.configSettingContractBandwidthV0(),
  xdr.ConfigSettingId.configSettingContractDataEntrySizeBytes(),
];

async function record(network) {
  const rpcUrl = RPC_URLS[network];
  if (!rpcUrl) throw new Error(`unknown network "${network}", use mainnet or testnet`);
  const keys = SETTING_IDS.map((configSettingId) =>
    xdr.LedgerKey.configSetting(new xdr.LedgerKeyConfigSetting({ configSettingId })).toXDR("base64"),
  );
  const res = await fetch(rpcUrl, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getLedgerEntries", params: { keys } }),
  });
  if (!res.ok) throw new Error(`${network}: HTTP ${res.status} from ${rpcUrl}`);
  const response = await res.json();
  if (response.error) throw new Error(`${network}: RPC error ${JSON.stringify(response.error)}`);
  const found = response.result?.entries?.length ?? 0;
  if (found !== keys.length) throw new Error(`${network}: expected ${keys.length} entries, got ${found}`);

  const fixture = {
    network,
    rpcUrl,
    recordedAt: new Date().toISOString(),
    method: "getLedgerEntries",
    keys,
    response,
  };
  const out = new URL(`../packages/core/test/fixtures/config-${network}.json`, import.meta.url);
  await writeFile(out, JSON.stringify(fixture, null, 2) + "\n");
  console.log(`${network}: latestLedger ${response.result.latestLedger}, wrote ${out.pathname}`);
}

const networks = process.argv.slice(2).length > 0 ? process.argv.slice(2) : Object.keys(RPC_URLS);
for (const network of networks) {
  try {
    await record(network);
  } catch (err) {
    console.error(err instanceof Error ? err.message : err);
    process.exitCode = 1;
  }
}
