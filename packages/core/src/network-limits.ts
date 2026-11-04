// Reads the per-transaction Soroban limits from the network config settings.
// No limit value lives in this file: every number comes from the ledger.
import { xdr, type rpc } from "@stellar/stellar-sdk";
import type { NetworkLimits, RpcLike } from "./types.js";

/** The config settings that hold the per-transaction limits the engine needs. */
const LEDGER_COST = xdr.ConfigSettingId.configSettingContractLedgerCostV0();
const LEDGER_COST_EXT = xdr.ConfigSettingId.configSettingContractLedgerCostExtV0();
const BANDWIDTH = xdr.ConfigSettingId.configSettingContractBandwidthV0();
const DATA_ENTRY_SIZE = xdr.ConfigSettingId.configSettingContractDataEntrySizeBytes();
const REQUIRED_SETTINGS = [LEDGER_COST, LEDGER_COST_EXT, BANDWIDTH, DATA_ENTRY_SIZE];

/** Thrown when the RPC response lacks a config setting. No default is ever used instead. */
export class MissingConfigSettingError extends Error {
  readonly setting: string;

  constructor(setting: string) {
    super(`config setting ${setting} is missing from the RPC response, the limits cannot be read`);
    this.name = "MissingConfigSettingError";
    this.setting = setting;
  }
}

/** Ledger keys of the config settings, in a stable order. */
function networkLimitKeys(): xdr.LedgerKey[] {
  return REQUIRED_SETTINGS.map((configSettingId) =>
    xdr.LedgerKey.configSetting(new xdr.LedgerKeyConfigSetting({ configSettingId })),
  );
}

/** Reads the limits with one getLedgerEntries call. ledgerSeq is the response latestLedger. */
export async function readNetworkLimits(rpc: RpcLike): Promise<NetworkLimits> {
  let response: rpc.Api.GetLedgerEntriesResponse;
  try {
    response = await rpc.getLedgerEntries(...networkLimitKeys());
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    throw new Error(`could not read the network config settings: ${reason}`, { cause: err });
  }
  return parseNetworkLimits(response.entries, response.latestLedger);
}

/** Builds NetworkLimits from decoded config setting entries. Pure, used by tests on recorded data. */
export function parseNetworkLimits(
  entries: readonly rpc.Api.LedgerEntryResult[],
  ledgerSeq: number,
): NetworkLimits {
  const bySetting = new Map<number, xdr.ConfigSettingEntry>();
  for (const entry of entries) {
    if (entry.val.switch().value !== xdr.LedgerEntryType.configSetting().value) {
      throw new Error(`unexpected ${entry.val.switch().name} entry in the config setting response`);
    }
    const setting = entry.val.configSetting();
    bySetting.set(setting.switch().value, setting);
  }
  const find = (id: xdr.ConfigSettingId): xdr.ConfigSettingEntry => {
    const setting = bySetting.get(id.value);
    if (!setting) throw new MissingConfigSettingError(id.name);
    return setting;
  };
  const cost = find(LEDGER_COST).contractLedgerCost();
  const costExt = find(LEDGER_COST_EXT).contractLedgerCostExt();
  const bandwidth = find(BANDWIDTH).contractBandwidth();
  const entrySize = find(DATA_ENTRY_SIZE).contractDataEntrySizeBytes();

  const limits: NetworkLimits = {
    txMaxDiskReadEntries: cost.txMaxDiskReadEntries(),
    txMaxDiskReadBytes: cost.txMaxDiskReadBytes(),
    txMaxWriteLedgerEntries: cost.txMaxWriteLedgerEntries(),
    txMaxWriteBytes: cost.txMaxWriteBytes(),
    txMaxFootprintEntries: costExt.txMaxFootprintEntries(),
    txMaxSizeBytes: bandwidth.txMaxSizeBytes(),
    contractDataEntrySizeBytes: entrySize,
    ledgerSeq,
  };
  // The RPC is outside our control, so a zero or malformed limit stops the run here.
  for (const [name, value] of Object.entries(limits)) {
    if (!Number.isSafeInteger(value) || value <= 0) {
      throw new Error(`network limit ${name} is not a positive integer: ${String(value)}`);
    }
  }
  return limits;
}
