// An in-memory chain for extend tests, on top of the restore chain. It simulates and applies
// ExtendFootprintTTLOp transactions, and answers the state archival setting the planner reads.
import { SorobanDataBuilder, xdr, rpc, type Transaction } from "@stellar/stellar-sdk";
import { contractDataKey, keyToBase64 } from "../../src/ledger-keys.js";
import type { RpcLike } from "../../src/types.js";
import { contractDataEntry } from "./fake-rpc.js";
import { LATEST, createChain, successSim, type Chain, type ChainOptions } from "./chain-rpc.js";

export const MAX_ENTRY_TTL = 3_110_400;
export const MIN_PERSISTENT_TTL = 2_073_600;

export interface ExtendChainOptions extends Omit<ChainOptions, "archivedKeys" | "liveKeys"> {
  /** Live persistent data keys, each live until `liveUntil`. */
  keys: number;
  /** Ledger the data keys live until. Default is shortly after the latest ledger. */
  liveUntil?: number;
  /** Fee of one simulated extension. The fee grows by perKeyFee for each key. */
  extendBaseFee?: number;
  extendPerKeyFee?: number;
  /** The simulation fails with a resource error above this many keys. */
  extendKeyLimit?: number;
  /** The simulation answers with a footprint that breaks the rules. */
  badFootprint?: "read-write" | "foreign-key";
}

export interface SentExtend {
  hash: string;
  source: string;
  sequence: string;
  keys: string[];
  extendTo: number;
  signed: boolean;
}

export interface ExtendChain {
  chain: Chain;
  rpc: RpcLike;
  contractId: string;
  keys: xdr.LedgerKey[];
  sentExtends: SentExtend[];
  /** Key counts of every extend simulation, in order. */
  extendSimulations: number[];
  /** Moves the ledger the RPC reports and the transactions run in. */
  setLedger(ledger: number): void;
  setLiveUntil(key: xdr.LedgerKey, ledger: number): void;
  liveUntilOf(key: xdr.LedgerKey): number | undefined;
  /** Stores an entry that reads as TTL 0 and is live for the restore simulation, like stellar-rpc issue 990. */
  addZeroTtlLive(key: xdr.LedgerKey): void;
  addEntry(key: xdr.LedgerKey, liveUntil: number): void;
}

function stateArchivalEntry(): xdr.LedgerEntryData {
  return xdr.LedgerEntryData.configSetting(
    xdr.ConfigSettingEntry.configSettingStateArchival(
      new xdr.StateArchivalSettings({
        maxEntryTtl: MAX_ENTRY_TTL,
        minTemporaryTtl: 16,
        minPersistentTtl: MIN_PERSISTENT_TTL,
        persistentRentRateDenominator: xdr.Int64.fromString("1"),
        tempRentRateDenominator: xdr.Int64.fromString("1"),
        maxEntriesToArchive: 1,
        liveSorobanStateSizeWindowSampleSize: 1,
        liveSorobanStateSizeWindowSamplePeriod: 1,
        evictionScanSize: 1,
        startingEvictionScanLevel: 1,
      }),
    ),
  );
}

function resultXdr(fee: number): xdr.TransactionResult {
  return new xdr.TransactionResult({
    feeCharged: xdr.Int64.fromString(String(fee)),
    result: xdr.TransactionResultResult.txSuccess([]),
    ext: new xdr.TransactionResultExt(0),
  });
}

const footprintOf = (tx: Transaction) => tx.toEnvelope().v1().tx().ext().sorobanData().resources().footprint();
const isExtend = (tx: Transaction): boolean => tx.operations[0]?.type === "extendFootprintTtl";

export function createExtendChain(options: ExtendChainOptions): ExtendChain {
  const chain = createChain({ ...options, archivedKeys: 0, liveKeys: options.keys });
  const entries = chain.fake.entries;
  const stateKey = xdr.LedgerKey.configSetting(
    new xdr.LedgerKeyConfigSetting({ configSettingId: xdr.ConfigSettingId.configSettingStateArchival() }),
  );
  entries.set(keyToBase64(stateKey), { data: stateArchivalEntry(), liveUntil: LATEST + 1_000_000 });
  const liveUntil = options.liveUntil ?? LATEST + 5000;
  for (const e of entries.values()) {
    // The contract code starts archived in the restore chain. Here every contract entry is live.
    if (e.data.switch().value !== xdr.LedgerEntryType.configSetting().value) e.liveUntil = liveUntil;
  }
  const zeroLive = new Set<string>();
  const sentExtends: SentExtend[] = [];
  const extendSimulations: number[] = [];
  const pending = new Map<string, { fee: number; ledger: number }>();
  const baseFee = options.extendBaseFee ?? 5000;
  const perKeyFee = options.extendPerKeyFee ?? 100;
  const feeCharged = options.feeCharged ?? 4000;
  let sendCount = 0;
  let now = LATEST;

  const isLive = (k: xdr.LedgerKey): boolean => {
    const e = entries.get(keyToBase64(k));
    return e !== undefined && (e.liveUntil >= now || zeroLive.has(keyToBase64(k)));
  };

  const impl = {
    ...chain.rpc,
    async simulateTransaction(tx: Transaction) {
      if (!isExtend(tx)) {
        // A restore simulation, as the zero TTL probe sends it. It keeps only the entries that are archived.
        chain.calls.push("simulateTransaction");
        const asked = footprintOf(tx).readWrite();
        return successSim(asked.filter((k) => !isLive(k) && entries.has(keyToBase64(k))), 3000);
      }
      chain.calls.push("simulateTransaction");
      const asked = footprintOf(tx).readOnly();
      extendSimulations.push(asked.length);
      if (options.extendKeyLimit !== undefined && asked.length > options.extendKeyLimit) {
        return { _parsed: true, id: "1", latestLedger: now, events: [], error: "transaction exceeds the network resource limit" } as rpc.Api.SimulateTransactionErrorResponse;
      }
      if (asked.some((k) => !isLive(k))) {
        return { _parsed: true, id: "1", latestLedger: now, events: [], error: "entry is archived or missing" } as rpc.Api.SimulateTransactionErrorResponse;
      }
      const readOnly = options.badFootprint === "foreign-key" ? [...asked, contractDataKey(chain.contractId, xdr.ScVal.scvSymbol("Foreign"))] : asked;
      const data = new SorobanDataBuilder()
        .setReadOnly(readOnly)
        .setReadWrite(options.badFootprint === "read-write" ? asked.slice(0, 1) : [])
        .setResources(0, 0, 0)
        .setResourceFee(BigInt(baseFee + perKeyFee * asked.length))
        .build();
      return {
        _parsed: true,
        id: "1",
        latestLedger: now,
        events: [],
        minResourceFee: String(baseFee),
        transactionData: new SorobanDataBuilder(data),
      } as rpc.Api.SimulateTransactionSuccessResponse;
    },
    async sendTransaction(tx: Transaction) {
      chain.calls.push("sendTransaction");
      sendCount += 1;
      const hash = tx.hash().toString("hex");
      const op = tx.operations[0] as { extendTo: number };
      const keys = footprintOf(tx).readOnly();
      sentExtends.push({ hash, source: tx.source, sequence: tx.sequence, keys: keys.map(keyToBase64), extendTo: op.extendTo, signed: tx.signatures.length > 0 });
      pending.set(hash, { fee: Math.min(feeCharged, Number(tx.fee)), ledger: now + sendCount });
      for (const k of keys) {
        const e = entries.get(keyToBase64(k));
        if (e) // The transaction runs in the ledger the chain is at, so the entry lives until that ledger plus extendTo.
        e.liveUntil = now + op.extendTo;
      }
      return { status: "PENDING", hash, latestLedger: now, latestLedgerCloseTime: 0 } as rpc.Api.SendTransactionResponse;
    },
    async getTransaction(hash: string) {
      chain.calls.push("getTransaction");
      const p = pending.get(hash);
      if (!p) return { status: "NOT_FOUND", latestLedger: now } as unknown as rpc.Api.GetTransactionResponse;
      return { status: "SUCCESS", latestLedger: now + 10, ledger: p.ledger, resultXdr: resultXdr(p.fee) } as unknown as rpc.Api.GetTransactionResponse;
    },
  } as unknown as RpcLike;

  return {
    chain,
    rpc: impl,
    contractId: chain.contractId,
    keys: chain.liveDataKeys,
    sentExtends,
    extendSimulations,
    setLedger(ledger) {
      now = ledger;
      chain.fake.setLatestLedger(ledger);
    },
    setLiveUntil(key, ledger) {
      const e = entries.get(keyToBase64(key));
      if (e) e.liveUntil = ledger;
    },
    liveUntilOf: (key) => entries.get(keyToBase64(key))?.liveUntil,
    addZeroTtlLive(key) {
      zeroLive.add(keyToBase64(key));
      entries.set(keyToBase64(key), { data: contractDataEntry(key), liveUntil: 0 });
    },
    addEntry(key, until) {
      entries.set(keyToBase64(key), { data: contractDataEntry(key), liveUntil: until });
    },
  };
}
