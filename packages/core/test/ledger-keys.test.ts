import { describe, expect, it } from "vitest";
import { Address, xdr } from "@stellar/stellar-sdk";
import {
  codeKeyFromInstance,
  contractDataKey,
  dedupeKeys,
  instanceKey,
  keyBelongsToContract,
  keyFromBase64,
  keyToBase64,
} from "../src/ledger-keys.js";
import { MAX_KEY_FILE_KEYS, parseKeyFile } from "../src/key-file.js";
import { contractDataEntry, instanceEntry, testContractId } from "./helpers/fake-rpc.js";

const CONTRACT = testContractId(1);
const OTHER = testContractId(2);

function expectPersistentKeyOf(key: xdr.LedgerKey, contractId: string, scVal: xdr.ScVal): void {
  expect(key.switch()).toBe(xdr.LedgerEntryType.contractData());
  const cd = key.contractData();
  expect(Address.fromScAddress(cd.contract()).toString()).toBe(contractId);
  expect(cd.durability()).toBe(xdr.ContractDataDurability.persistent());
  expect(cd.key().toXDR("base64")).toBe(scVal.toXDR("base64"));
}

describe("parseKeyFile", () => {
  it("KF-01 turns symbol strings and ScVal XDR into persistent data keys of the contract", () => {
    const vecKey = xdr.ScVal.scvVec([xdr.ScVal.scvSymbol("Item"), xdr.ScVal.scvU32(7)]);
    const keys = parseKeyFile({ persistent: ["COUNTER", { xdr: vecKey.toXDR("base64") }] }, CONTRACT);
    expect(keys).toHaveLength(2);
    expectPersistentKeyOf(keys[0]!, CONTRACT, xdr.ScVal.scvSymbol("COUNTER"));
    expectPersistentKeyOf(keys[1]!, CONTRACT, vecKey);
  });

  it("KF-02 uses a full ledger key as given when it belongs to the contract", () => {
    const given = contractDataKey(CONTRACT, xdr.ScVal.scvU64(new xdr.Uint64(42)));
    const keys = parseKeyFile({ persistent: [{ ledgerKey: keyToBase64(given) }] }, CONTRACT);
    expect(keys.map(keyToBase64)).toEqual([keyToBase64(given)]);
  });

  it("KF-03 removes duplicates and keeps the first occurrence order", () => {
    const sym = xdr.ScVal.scvSymbol("A");
    const keys = parseKeyFile(
      { persistent: ["A", "B", { xdr: sym.toXDR("base64") }, { ledgerKey: keyToBase64(contractDataKey(CONTRACT, sym)) }] },
      CONTRACT,
    );
    expect(keys).toHaveLength(2);
    expectPersistentKeyOf(keys[0]!, CONTRACT, sym);
  });

  it("KF-03 rejects a ledger key of another contract", () => {
    const foreign = keyToBase64(contractDataKey(OTHER, xdr.ScVal.scvSymbol("A")));
    expect(() => parseKeyFile({ persistent: [{ ledgerKey: foreign }] }, CONTRACT)).toThrow(/another contract/);
  });

  it("KF-03 rejects a temporary key and a key that is not contract data", () => {
    const temp = contractDataKey(CONTRACT, xdr.ScVal.scvSymbol("A"), xdr.ContractDataDurability.temporary());
    expect(() => parseKeyFile({ persistent: [{ ledgerKey: keyToBase64(temp) }] }, CONTRACT)).toThrow(/not persistent/);
    const code = xdr.LedgerKey.contractCode(new xdr.LedgerKeyContractCode({ hash: Buffer.alloc(32, 1) }));
    expect(() => parseKeyFile({ persistent: [{ ledgerKey: keyToBase64(code) }] }, CONTRACT)).toThrow(/expected contract data/);
  });

  it.each([
    ["a symbol with a bad character", ["BAD-NAME"]],
    ["a symbol over 32 characters", ["A".repeat(33)]],
    ["an empty symbol", [""]],
    ["a number", [5]],
    ["null", [null]],
    ["an object with an unknown field", [{ key: "A" }]],
    ["an object with two fields", [{ xdr: "AAAAAQ==", ledgerKey: "AAAAAQ==" }]],
    ["ScVal XDR that is not base64", [{ xdr: "not base64!" }]],
    ["ScVal XDR that does not decode", [{ xdr: "AAAA/w==" }]],
    ["ScVal XDR with trailing bytes", [{ xdr: Buffer.concat([xdr.ScVal.scvU32(1).toXDR(), Buffer.alloc(4)]).toString("base64") }]],
    ["a ledger key that does not decode", [{ ledgerKey: "AAAA" }]],
  ])("KF-03 rejects %s with the entry index", (_label, persistent) => {
    expect(() => parseKeyFile({ persistent }, CONTRACT)).toThrow(/persistent\[0\]/);
  });

  it.each([
    ["an array", []],
    ["null", null],
    ["a string", "COUNTER"],
    ["an unknown top-level field", { persistent: [], extra: [] }],
    ["a non-array persistent value", { persistent: "COUNTER" }],
    ["a missing persistent field", {}],
  ])("KF-03 rejects a key file that is %s", (_label, json) => {
    expect(() => parseKeyFile(json, CONTRACT)).toThrow();
  });

  it("KF-03 rejects a key file over the key cap before decoding", () => {
    const persistent = new Array<string>(MAX_KEY_FILE_KEYS + 1).fill("A");
    expect(() => parseKeyFile({ persistent }, CONTRACT)).toThrow(/limit is 100000/);
  });

  it("KF-03 rejects an invalid contract ID", () => {
    expect(() => parseKeyFile({ persistent: [] }, "CNOTACONTRACT")).toThrow(/invalid contract ID/);
    expect(() => parseKeyFile({ persistent: [] }, "GBHBJH4MG6GPNVPZLB5AOLTDWGDOI3H7GDATDIMMCAWH3VXTLTR26MHQ")).toThrow(
      /invalid contract ID/,
    );
  });
});

describe("instance and code keys", () => {
  it("KF-04 builds the instance key from the contract ID alone", () => {
    expectPersistentKeyOf(instanceKey(CONTRACT), CONTRACT, xdr.ScVal.scvLedgerKeyContractInstance());
  });

  it("KF-04 derives the contract code key from a Wasm instance", () => {
    const hash = Buffer.alloc(32, 9);
    const code = codeKeyFromInstance(instanceEntry(CONTRACT, hash));
    expect(code?.switch()).toBe(xdr.LedgerEntryType.contractCode());
    expect(code?.contractCode().hash().equals(hash)).toBe(true);
  });

  it("KF-04 gives no code key for a Stellar asset contract", () => {
    expect(codeKeyFromInstance(instanceEntry(CONTRACT))).toBeUndefined();
  });

  it("KF-04 rejects entry data that is not a contract instance", () => {
    const data = contractDataEntry(contractDataKey(CONTRACT, xdr.ScVal.scvSymbol("A")));
    expect(() => codeKeyFromInstance(data)).toThrow(/does not hold a contract instance/);
  });
});

describe("key helpers", () => {
  it("round trips a key through base64 and rejects bad input", () => {
    const key = contractDataKey(CONTRACT, xdr.ScVal.scvSymbol("A"));
    expect(keyToBase64(keyFromBase64(keyToBase64(key)))).toBe(keyToBase64(key));
    expect(() => keyFromBase64("%%%")).toThrow(/not base64/);
    expect(() => keyFromBase64("AAAA")).toThrow(/not valid XDR/);
  });

  it("dedupes keys by value", () => {
    const a = contractDataKey(CONTRACT, xdr.ScVal.scvSymbol("A"));
    const b = contractDataKey(CONTRACT, xdr.ScVal.scvSymbol("B"));
    const a2 = contractDataKey(CONTRACT, xdr.ScVal.scvSymbol("A"));
    expect(dedupeKeys([a, b, a2]).map(keyToBase64)).toEqual([a, b].map(keyToBase64));
  });

  it("knows which contract a key belongs to", () => {
    const key = contractDataKey(CONTRACT, xdr.ScVal.scvSymbol("A"));
    expect(keyBelongsToContract(key, CONTRACT)).toBe(true);
    expect(keyBelongsToContract(key, OTHER)).toBe(false);
    const code = xdr.LedgerKey.contractCode(new xdr.LedgerKeyContractCode({ hash: Buffer.alloc(32) }));
    expect(keyBelongsToContract(code, CONTRACT)).toBe(false);
  });
});
