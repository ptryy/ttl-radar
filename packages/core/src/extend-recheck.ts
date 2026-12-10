// Reads a batch of keys again right before it is sent, and keeps only the entries that still need
// the extension. An entry another account already extended, or one that is gone, is dropped.
import { xdr } from "@stellar/stellar-sdk";
import { probeZeroTtl } from "./archive-probe.js";
import { readEntryStates } from "./entry-state.js";
import { keyToBase64 } from "./ledger-keys.js";
import type { RpcLike } from "./types.js";

function isTemporary(key: xdr.LedgerKey): boolean {
  return (
    key.switch().value === xdr.LedgerEntryType.contractData().value &&
    key.contractData().durability().value === xdr.ContractDataDurability.temporary().value
  );
}

/**
 * Returns the keys that are live and expire before `liveUntilLedger`. A persistent entry that comes back
 * with TTL 0 is live or archived, so a restore simulation tells which, as `scan` does. Temporary
 * entries with TTL 0 are dropped, because nothing can tell they are live.
 */
export async function keysStillNeedingExtension(
  server: RpcLike,
  passphrase: string,
  keys: readonly xdr.LedgerKey[],
  liveUntilLedger: number,
): Promise<xdr.LedgerKey[]> {
  const { states } = await readEntryStates(server, keys);
  const byKey = new Map(states.map((s) => [s.key, s]));
  const zeroTtl = keys.filter((k) => byKey.get(keyToBase64(k))?.liveUntilLedgerSeq === 0 && !isTemporary(k));
  const verdicts = await probeZeroTtl(server, passphrase, zeroTtl);
  return keys.filter((k) => {
    const s = byKey.get(keyToBase64(k));
    if (!s || s.status === "missing" || s.liveUntilLedgerSeq === undefined) return false;
    if (s.status === "live") return s.liveUntilLedgerSeq < liveUntilLedger;
    return s.liveUntilLedgerSeq === 0 && verdicts.get(s.key) === "live";
  });
}
