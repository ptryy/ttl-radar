// Reads the state archival settings from the network config. No value lives in this file:
// every number comes from the ledger, like the per-transaction limits.
import { xdr, type rpc } from "@stellar/stellar-sdk";
import { MissingConfigSettingError } from "./network-limits.js";
import type { RpcLike } from "./types.js";

const STATE_ARCHIVAL = xdr.ConfigSettingId.configSettingStateArchival();

export interface StateArchival {
  /** Longest TTL any entry can have, in ledgers. An extension cannot go past it. */
  maxEntryTtl: number;
  /** Shortest TTL a new persistent entry gets, in ledgers. */
  minPersistentTtl: number;
  /** Ledger sequence at which the settings were read. */
  ledgerSeq: number;
}

/** Builds StateArchival from decoded config setting entries. Pure, used by tests on recorded data. */
export function parseStateArchival(entries: readonly rpc.Api.LedgerEntryResult[], ledgerSeq: number): StateArchival {
  for (const entry of entries) {
    if (entry.val.switch().value !== xdr.LedgerEntryType.configSetting().value) {
      throw new Error(`unexpected ${entry.val.switch().name} entry in the config setting response`);
    }
  }
  const found = entries.map((e) => e.val.configSetting()).find((s) => s.switch().value === STATE_ARCHIVAL.value);
  if (!found) throw new MissingConfigSettingError(STATE_ARCHIVAL.name);
  const settings = found.stateArchivalSettings();
  const result: StateArchival = {
    maxEntryTtl: settings.maxEntryTtl(),
    minPersistentTtl: settings.minPersistentTtl(),
    ledgerSeq,
  };
  // The RPC is outside our control, so a zero or malformed value stops the run here.
  for (const [name, value] of Object.entries(result)) {
    if (!Number.isSafeInteger(value) || value <= 0) {
      throw new Error(`network setting ${name} is not a positive integer: ${String(value)}`);
    }
  }
  return result;
}

/** Reads the state archival settings with one getLedgerEntries call. */
export async function readStateArchival(server: Pick<RpcLike, "getLedgerEntries">): Promise<StateArchival> {
  const key = xdr.LedgerKey.configSetting(new xdr.LedgerKeyConfigSetting({ configSettingId: STATE_ARCHIVAL }));
  let response: rpc.Api.GetLedgerEntriesResponse;
  try {
    response = await server.getLedgerEntries(key);
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    throw new Error(`could not read the state archival settings: ${reason}`, { cause: err });
  }
  return parseStateArchival(response.entries ?? [], response.latestLedger);
}
