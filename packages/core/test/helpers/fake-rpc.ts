// In-memory stand-in for the RPC client. Unit tests never touch the network.
import { Address, Networks, StrKey, xdr, type rpc } from "@stellar/stellar-sdk";
import type { RpcLike } from "../../src/types.js";

export interface FakeEntry {
  data: xdr.LedgerEntryData;
  liveUntil: number;
  lastModified?: number;
}

export interface FakeRpcOptions {
  latestLedger?: number;
  passphrase?: string;
  protocolVersion?: number;
  /** Map of LedgerKey base64 to the stored entry. */
  entries?: Map<string, FakeEntry>;
  /** Lets a test change the answer of one getLedgerEntries call, for example to add a key. */
  transformLedgerEntries?: (
    response: rpc.Api.GetLedgerEntriesResponse,
    keys: xdr.LedgerKey[],
  ) => rpc.Api.GetLedgerEntriesResponse;
}

export interface FakeRpc {
  /** Pass this where the core expects an RpcLike. */
  rpc: RpcLike;
  entries: Map<string, FakeEntry>;
  /** Key count of every getLedgerEntries call, in order. */
  ledgerEntryCalls: number[];
  /** Names of methods that were called, in order. */
  calls: string[];
  setLatestLedger(seq: number): void;
}

function notInFake(name: string): never {
  throw new Error(`fake RPC: ${name} is not available in this test`);
}

export function createFakeRpc(options: FakeRpcOptions = {}): FakeRpc {
  let latestLedger = options.latestLedger ?? 1000;
  const entries = options.entries ?? new Map<string, FakeEntry>();
  const calls: string[] = [];
  const ledgerEntryCalls: number[] = [];
  const passphrase = options.passphrase ?? Networks.TESTNET;
  const protocolVersion = options.protocolVersion ?? 23;

  const impl = {
    async getNetwork() {
      calls.push("getNetwork");
      return { passphrase, protocolVersion };
    },
    async getLatestLedger() {
      calls.push("getLatestLedger");
      return { id: "fake", sequence: latestLedger, protocolVersion };
    },
    async getLedgerEntries(...keys: xdr.LedgerKey[]) {
      calls.push("getLedgerEntries");
      ledgerEntryCalls.push(keys.length);
      const found: rpc.Api.LedgerEntryResult[] = [];
      for (const key of keys) {
        const entry = entries.get(key.toXDR("base64"));
        if (!entry) continue;
        found.push({
          key,
          val: entry.data,
          liveUntilLedgerSeq: entry.liveUntil,
          lastModifiedLedgerSeq: entry.lastModified ?? 1,
        });
      }
      const response: rpc.Api.GetLedgerEntriesResponse = { latestLedger, entries: found };
      return options.transformLedgerEntries ? options.transformLedgerEntries(response, keys) : response;
    },
    simulateTransaction: () => notInFake("simulateTransaction"),
    getAccount: () => notInFake("getAccount"),
    sendTransaction: () => notInFake("sendTransaction"),
    getTransaction: () => notInFake("getTransaction"),
  };

  return {
    // The fake implements only the members tests read, so it is widened to the RpcLike shape here.
    rpc: impl as unknown as RpcLike,
    entries,
    ledgerEntryCalls,
    calls,
    setLatestLedger(seq: number) {
      latestLedger = seq;
    },
  };
}

/** A valid contract ID that is the same for the same seed, so tests stay deterministic. */
export function testContractId(seed: number): string {
  const bytes = Buffer.alloc(32);
  for (let i = 0; i < bytes.length; i += 1) bytes[i] = (seed * 31 + i * 7) % 256;
  return StrKey.encodeContract(bytes);
}

/** Entry data for a contract data key, holding the given value. */
export function contractDataEntry(key: xdr.LedgerKey, val: xdr.ScVal = xdr.ScVal.scvU32(1)): xdr.LedgerEntryData {
  const k = key.contractData();
  return xdr.LedgerEntryData.contractData(
    new xdr.ContractDataEntry({
      ext: new xdr.ExtensionPoint(0),
      contract: k.contract(),
      key: k.key(),
      durability: k.durability(),
      val,
    }),
  );
}

/** Instance entry data. Pass a 32 byte Wasm hash, or omit it for a Stellar asset contract. */
export function instanceEntry(contractId: string, wasmHash?: Buffer): xdr.LedgerEntryData {
  const executable = wasmHash
    ? xdr.ContractExecutable.contractExecutableWasm(wasmHash)
    : xdr.ContractExecutable.contractExecutableStellarAsset();
  return xdr.LedgerEntryData.contractData(
    new xdr.ContractDataEntry({
      ext: new xdr.ExtensionPoint(0),
      contract: new Address(contractId).toScAddress(),
      key: xdr.ScVal.scvLedgerKeyContractInstance(),
      durability: xdr.ContractDataDurability.persistent(),
      val: xdr.ScVal.scvContractInstance(new xdr.ScContractInstance({ executable, storage: null })),
    }),
  );
}
