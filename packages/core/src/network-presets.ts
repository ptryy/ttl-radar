// Network presets: passphrase, default RPC endpoint and StellarExpert API base per network.
import { Networks } from "@stellar/stellar-sdk";
import type { NetworkName } from "./types.js";

export interface NetworkPreset {
  passphrase: string;
  rpcUrl: string;
  explorerApiBase: string;
}

export interface ResolvedNetwork extends NetworkPreset {
  name: NetworkName;
}

export const NETWORKS: Readonly<Record<NetworkName, Readonly<NetworkPreset>>> = Object.freeze({
  mainnet: Object.freeze({
    passphrase: Networks.PUBLIC,
    rpcUrl: "https://mainnet.sorobanrpc.com",
    explorerApiBase: "https://api.stellar.expert/explorer/public",
  }),
  testnet: Object.freeze({
    passphrase: Networks.TESTNET,
    rpcUrl: "https://soroban-testnet.stellar.org",
    explorerApiBase: "https://api.stellar.expert/explorer/testnet",
  }),
});

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1"]);

export function isNetworkName(value: unknown): value is NetworkName {
  return typeof value === "string" && Object.prototype.hasOwnProperty.call(NETWORKS, value);
}

/**
 * Checks an RPC URL. Only https is accepted, except plain http to a local node.
 * Returns the URL as given so the caller keeps any path the node needs.
 */
export function validateRpcUrl(rpcUrl: string): string {
  let url: URL;
  try {
    url = new URL(rpcUrl);
  } catch {
    throw new Error(`invalid RPC URL: ${JSON.stringify(rpcUrl)}`);
  }
  if (url.protocol === "https:") return rpcUrl;
  if (url.protocol === "http:" && LOCAL_HOSTS.has(url.hostname)) return rpcUrl;
  throw new Error(
    `RPC URL must use https (plain http is allowed only for localhost and 127.0.0.1): ${url.origin}`,
  );
}

/** Resolves a network name and an optional RPC URL override into a full preset. */
export function resolveNetwork(name: string, rpcUrl?: string): ResolvedNetwork {
  if (!isNetworkName(name)) {
    throw new Error(
      `unknown network ${JSON.stringify(name)}, expected one of: ${Object.keys(NETWORKS).join(", ")}`,
    );
  }
  const preset = NETWORKS[name];
  return {
    name,
    passphrase: preset.passphrase,
    rpcUrl: rpcUrl === undefined ? preset.rpcUrl : validateRpcUrl(rpcUrl),
    explorerApiBase: preset.explorerApiBase,
  };
}
