// Tells a live persistent entry from an archived one when the RPC reports liveUntilLedgerSeq 0.
// stellar-rpc issue 990 (https://github.com/stellar/stellar-rpc/issues/990, open): getLedgerEntries can
// return 0 for a live persistent entry. Since protocol 23 an archived persistent entry also comes back
// with 0, so the TTL alone cannot tell them apart.
//
// The probe simulates one RestoreFootprintOp with the keys. The RPC keeps in the read write footprint
// only the keys that are archived and drops the live ones. The transaction is never signed or sent.
// The source is a fixed public key with sequence 0. Simulation does not load the source account, so
// it need not exist on the network (checked on testnet with an unfunded account).
import { Account, StrKey, type xdr } from "@stellar/stellar-sdk";
import { keyToBase64 } from "./ledger-keys.js";
import { readNetworkLimits } from "./network-limits.js";
import { buildRestoreTx, simulateRestore } from "./restore-tx.js";
import type { RpcLike } from "./types.js";

/** The all-zero ed25519 public key. Nobody signs with it, and the probe never sends anything. */
export const PROBE_SOURCE = StrKey.encodeEd25519PublicKey(Buffer.alloc(32));

export type ProbeVerdict = "archived" | "live" | "unknown";

type ProbeRpc = Pick<RpcLike, "simulateTransaction" | "getLedgerEntries">;

async function probeBatch(
  rpc: ProbeRpc,
  passphrase: string,
  keys: xdr.LedgerKey[],
  out: Map<string, ProbeVerdict>,
): Promise<void> {
  let verdict: Map<string, ProbeVerdict> | undefined;
  let resourceLimit = false;
  try {
    const tx = buildRestoreTx({
      source: new Account(PROBE_SOURCE, "0"),
      keys,
      networkPassphrase: passphrase,
      inclusionFee: "100",
    });
    const sim = await simulateRestore(rpc, tx, keys);
    if (sim.ok) {
      const archived = new Set(sim.footprintKeys);
      verdict = new Map(keys.map((k) => [keyToBase64(k), archived.has(keyToBase64(k)) ? "archived" : "live"]));
    } else {
      resourceLimit = sim.resourceLimit;
    }
  } catch {
    // A network error or a malformed answer leaves the verdict unknown.
  }
  if (verdict) {
    for (const [key, v] of verdict) out.set(key, v);
  } else if (resourceLimit && keys.length > 1) {
    const half = Math.ceil(keys.length / 2);
    await probeBatch(rpc, passphrase, keys.slice(0, half), out);
    await probeBatch(rpc, passphrase, keys.slice(half), out);
  } else {
    for (const k of keys) out.set(keyToBase64(k), "unknown");
  }
}

/**
 * Probes persistent keys that came back with TTL 0. Returns a verdict per key (base64).
 * Each simulation holds as many keys as one restore can touch, read from the network limits.
 * "unknown" means the simulation failed, and the caller must not treat the key as archived.
 */
export async function probeZeroTtl(
  rpc: ProbeRpc,
  passphrase: string,
  keys: readonly xdr.LedgerKey[],
): Promise<Map<string, ProbeVerdict>> {
  const out = new Map<string, ProbeVerdict>();
  if (keys.length === 0) return out;
  let batchSize: number;
  try {
    const limits = await readNetworkLimits(rpc as RpcLike);
    batchSize = Math.max(1, Math.min(limits.txMaxDiskReadEntries, limits.txMaxWriteLedgerEntries));
  } catch {
    for (const k of keys) out.set(keyToBase64(k), "unknown");
    return out;
  }
  for (let start = 0; start < keys.length; start += batchSize) {
    await probeBatch(rpc, passphrase, keys.slice(start, start + batchSize), out);
  }
  return out;
}
