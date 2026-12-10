// A small in-memory chain on top of the fake RPC. It simulates and applies
// RestoreFootprint transactions, so plan and restore tests run end to end
// without a network.
import {
  Account,
  SorobanDataBuilder,
  Transaction,
  xdr,
  rpc,
} from "@stellar/stellar-sdk";
import { keyToBase64, codeKeyFromInstance, contractDataKey, instanceKey } from "../../src/ledger-keys.js";
import type { RpcLike } from "../../src/types.js";
import {
  contractDataEntry,
  createFakeRpc,
  instanceEntry,
  testContractId,
  type FakeEntry,
  type FakeRpc,
} from "./fake-rpc.js";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

export const LATEST = 5000;
export const ALIVE_AFTER_RESTORE = LATEST + 100_000;

export interface ChainOptions {
  /** Number of persistent data keys, all archived at the start. */
  archivedKeys: number;
  /** Number of persistent data keys that are live at the start. */
  liveKeys?: number;
  passphrase?: string;
  contractSeed?: number;
  /** Base resource fee of one simulated restore. The fee grows by perKeyFee for each key. */
  baseFee?: number;
  perKeyFee?: number;
  /** The simulation fails with a resource error above this many keys. */
  simulateKeyLimit?: number;
  /** The Nth sent transaction (1 based) fails on the network. */
  failTransaction?: number;
  /** The Nth sent transaction is refused when it is submitted. */
  rejectTransaction?: number;
  /** Fee charged by the network for each transaction, in stroops. Default 4000. */
  feeCharged?: number;
  /** Starting sequence number of every account. */
  sequence?: string;
}

export interface SentRecord {
  hash: string;
  source: string;
  sequence: string;
  keys: string[];
  signed: boolean;
  signedBy?: string[];
}

export interface Chain {
  fake: FakeRpc;
  rpc: RpcLike;
  contractId: string;
  dataKeys: xdr.LedgerKey[];
  liveDataKeys: xdr.LedgerKey[];
  sent: SentRecord[];
  simulated: string[][];
  /** Names of RPC methods in call order. */
  calls: string[];
  /** Makes the next send fail or pass, from the test. */
  restoreOutOfBand(keys: xdr.LedgerKey[]): void;
  isLive(key: xdr.LedgerKey): boolean;
}

const here = fileURLToPath(new URL(".", import.meta.url));

/** Config setting entries recorded from the network, so the planner reads real limits. */
export function configEntries(): Array<[string, FakeEntry]> {
  const fixture = JSON.parse(readFileSync(join(here, "..", "fixtures", "config-testnet.json"), "utf8")) as {
    response: { result: { entries: Array<{ key: string; xdr: string; liveUntilLedgerSeq?: number }> } };
  };
  return fixture.response.result.entries.map((e) => [
    e.key,
    { data: xdr.LedgerEntryData.fromXDR(e.xdr, "base64"), liveUntil: e.liveUntilLedgerSeq ?? LATEST + 1_000_000 },
  ]);
}

function dataKeyOf(contractId: string, i: number): xdr.LedgerKey {
  return contractDataKey(contractId, xdr.ScVal.scvVec([xdr.ScVal.scvSymbol("Item"), xdr.ScVal.scvU32(i)]));
}

function readWriteOf(tx: Transaction): xdr.LedgerKey[] {
  const env = tx.toEnvelope().v1().tx();
  const data = env.ext().sorobanData();
  return data.resources().footprint().readWrite();
}

export function successSim(keys: xdr.LedgerKey[], fee: number): rpc.Api.SimulateTransactionSuccessResponse {
  const data = new SorobanDataBuilder()
    .setReadWrite(keys)
    .setReadOnly([])
    .setResources(0, 3000, 2900)
    .setResourceFee(BigInt(fee))
    .build();
  return {
    _parsed: true,
    id: "1",
    latestLedger: LATEST,
    events: [],
    minResourceFee: String(fee),
    transactionData: new SorobanDataBuilder(data),
  } as rpc.Api.SimulateTransactionSuccessResponse;
}

function resultXdr(fee: number, ok: boolean): xdr.TransactionResult {
  return new xdr.TransactionResult({
    feeCharged: xdr.Int64.fromString(String(fee)),
    result: ok ? xdr.TransactionResultResult.txSuccess([]) : xdr.TransactionResultResult.txFailed([]),
    ext: new xdr.TransactionResultExt(0),
  });
}

export function createChain(options: ChainOptions): Chain {
  const contractId = testContractId(options.contractSeed ?? 11);
  const wasmHash = Buffer.alloc(32, 7);
  const entries = new Map<string, FakeEntry>(configEntries());

  const instKey = instanceKey(contractId);
  const instData = instanceEntry(contractId, wasmHash);
  entries.set(keyToBase64(instKey), { data: instData, liveUntil: ALIVE_AFTER_RESTORE });
  const codeKey = codeKeyFromInstance(instData);
  if (codeKey) {
    entries.set(keyToBase64(codeKey), {
      data: xdr.LedgerEntryData.contractCode(
        new xdr.ContractCodeEntry({
          ext: new xdr.ContractCodeEntryExt(0),
          hash: wasmHash,
          code: Buffer.alloc(64, 1),
        }),
      ),
      liveUntil: 0,
    });
  }

  const dataKeys: xdr.LedgerKey[] = [];
  for (let i = 0; i < options.archivedKeys; i += 1) {
    const k = dataKeyOf(contractId, i);
    dataKeys.push(k);
    entries.set(keyToBase64(k), { data: contractDataEntry(k), liveUntil: 0 });
  }
  const liveDataKeys: xdr.LedgerKey[] = [];
  for (let i = 0; i < (options.liveKeys ?? 0); i += 1) {
    const k = dataKeyOf(contractId, 1_000_000 + i);
    liveDataKeys.push(k);
    entries.set(keyToBase64(k), { data: contractDataEntry(k), liveUntil: ALIVE_AFTER_RESTORE });
  }

  const fake = createFakeRpc({ latestLedger: LATEST, passphrase: options.passphrase, entries });
  const sent: SentRecord[] = [];
  const simulated: string[][] = [];
  const pending = new Map<string, { ok: boolean; fee: number; ledger: number }>();
  const baseFee = options.baseFee ?? 3000;
  const perKeyFee = options.perKeyFee ?? 10;
  const feeCharged = options.feeCharged ?? 4000;
  let sendCount = 0;

  const isArchived = (k: xdr.LedgerKey): boolean => {
    const e = entries.get(keyToBase64(k));
    return e !== undefined && e.liveUntil < LATEST;
  };

  const impl = {
    ...fake.rpc,
    async simulateTransaction(tx: Transaction) {
      fake.calls.push("simulateTransaction");
      const asked = readWriteOf(tx);
      simulated.push(asked.map(keyToBase64));
      if (options.simulateKeyLimit !== undefined && asked.length > options.simulateKeyLimit) {
        return {
          _parsed: true,
          id: "1",
          latestLedger: LATEST,
          events: [],
          error: "transaction exceeds the network resource limit",
        } as rpc.Api.SimulateTransactionErrorResponse;
      }
      const archived = asked.filter(isArchived);
      return successSim(archived, baseFee + perKeyFee * archived.length);
    },
    async getAccount(id: string) {
      fake.calls.push("getAccount");
      return new Account(id, options.sequence ?? "100");
    },
    async sendTransaction(tx: Transaction) {
      fake.calls.push("sendTransaction");
      sendCount += 1;
      const hash = tx.hash().toString("hex");
      const keys = readWriteOf(tx).map(keyToBase64);
      sent.push({
        hash,
        source: tx.source,
        sequence: tx.sequence,
        keys,
        signed: tx.signatures.length > 0,
        signedBy: tx.signatures.map((s) => s.hint().toString("hex")),
      });
      if (options.rejectTransaction === sendCount) {
        return {
          status: "ERROR",
          hash,
          latestLedger: LATEST,
          latestLedgerCloseTime: 0,
          errorResult: new xdr.TransactionResult({
            feeCharged: xdr.Int64.fromString("0"),
            result: xdr.TransactionResultResult.txBadSeq(),
            ext: new xdr.TransactionResultExt(0),
          }),
        } as unknown as rpc.Api.SendTransactionResponse;
      }
      const ok = options.failTransaction !== sendCount;
      const ledger = LATEST + sendCount;
      // The real network never charges more than the fee in the envelope.
      pending.set(hash, { ok, fee: Math.min(feeCharged, Number(tx.fee)), ledger });
      if (ok) {
        for (const k of readWriteOf(tx)) {
          const e = entries.get(keyToBase64(k));
          if (e) e.liveUntil = ALIVE_AFTER_RESTORE;
        }
      }
      return { status: "PENDING", hash, latestLedger: LATEST, latestLedgerCloseTime: 0 } as rpc.Api.SendTransactionResponse;
    },
    async getTransaction(hash: string) {
      fake.calls.push("getTransaction");
      const p = pending.get(hash);
      if (!p) return { status: "NOT_FOUND", latestLedger: LATEST } as unknown as rpc.Api.GetTransactionResponse;
      return {
        status: p.ok ? "SUCCESS" : "FAILED",
        latestLedger: LATEST + 10,
        ledger: p.ledger,
        resultXdr: resultXdr(p.fee, p.ok),
      } as unknown as rpc.Api.GetTransactionResponse;
    },
  } as unknown as RpcLike;

  return {
    fake,
    rpc: impl,
    contractId,
    dataKeys,
    liveDataKeys,
    sent,
    simulated,
    calls: fake.calls,
    restoreOutOfBand(keys) {
      for (const k of keys) {
        const e = entries.get(keyToBase64(k));
        if (e) e.liveUntil = ALIVE_AFTER_RESTORE;
      }
    },
    isLive(key) {
      const e = entries.get(keyToBase64(key));
      return e !== undefined && e.liveUntil >= LATEST;
    },
  };
}
