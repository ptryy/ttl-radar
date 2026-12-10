import { xdr } from "@stellar/stellar-sdk";
import { describe, expect, it } from "vitest";
import { MAX_KEY_FILE_KEYS, parseKeyFile, parseScanKeyFile } from "../src/key-file.js";
import { contractDataKey, keyToBase64 } from "../src/ledger-keys.js";
import { testContractId } from "./helpers/fake-rpc.js";

const CONTRACT = testContractId(31);
const OTHER = testContractId(32);
const TOKEN = testContractId(33);

const vec = xdr.ScVal.scvVec([xdr.ScVal.scvSymbol("Item"), xdr.ScVal.scvU32(7)]);
const temporary = xdr.ContractDataDurability.temporary();

describe("parseScanKeyFile", () => {
  it("KS-01 reads persistent, temporary and balances lists", () => {
    const parsed = parseScanKeyFile(
      { persistent: ["COUNTER"], temporary: [{ xdr: vec.toXDR("base64") }], balances: [TOKEN, TOKEN] },
      CONTRACT,
    );
    expect(parsed.persistent.map(keyToBase64)).toEqual([keyToBase64(contractDataKey(CONTRACT, xdr.ScVal.scvSymbol("COUNTER")))]);
    expect(parsed.temporary.map(keyToBase64)).toEqual([keyToBase64(contractDataKey(CONTRACT, vec, temporary))]);
    expect(parsed.balances).toEqual([TOKEN]);
  });

  it("KS-02 accepts a file with only balances", () => {
    expect(parseScanKeyFile({ balances: [TOKEN] }, CONTRACT)).toEqual({ persistent: [], temporary: [], balances: [TOKEN] });
  });

  it("KS-03 takes a temporary ledger key only when it is temporary and owned by the contract", () => {
    const good = contractDataKey(CONTRACT, vec, temporary);
    expect(parseScanKeyFile({ temporary: [{ ledgerKey: keyToBase64(good) }] }, CONTRACT).temporary).toHaveLength(1);
    const persistent = contractDataKey(CONTRACT, vec);
    expect(() => parseScanKeyFile({ temporary: [{ ledgerKey: keyToBase64(persistent) }] }, CONTRACT)).toThrow(/temporary\[0\].*not temporary/);
    const foreign = contractDataKey(OTHER, vec, temporary);
    expect(() => parseScanKeyFile({ temporary: [{ ledgerKey: keyToBase64(foreign) }] }, CONTRACT)).toThrow(/another contract/);
    expect(() => parseScanKeyFile({ persistent: [{ ledgerKey: keyToBase64(good) }] }, CONTRACT)).toThrow(/not persistent/);
  });

  it.each([
    ["a balance that is not a string", { balances: [5] }],
    ["a balance that is not a contract ID", { balances: ["GBHBJH4MG6GPNVPZLB5AOLTDWGDOI3H7GDATDIMMCAWH3VXTLTR26MHQ"] }],
    ["a balances value that is not an array", { balances: TOKEN }],
    ["an unknown field", { balance: [TOKEN] }],
  ])("KS-04 rejects %s", (_label, json) => {
    expect(() => parseScanKeyFile(json, CONTRACT)).toThrow();
  });

  it("KS-05 counts the three lists together against the key cap", () => {
    const third = Math.ceil((MAX_KEY_FILE_KEYS + 1) / 3);
    const list = new Array<string>(third).fill("A");
    expect(() => parseScanKeyFile({ persistent: list, temporary: list, balances: list }, CONTRACT)).toThrow(/limit is 100000/);
  });
});

describe("parseKeyFile with the scan lists", () => {
  it("KS-06 returns only the persistent keys, so plan ignores temporary and balances", () => {
    const withExtras = parseKeyFile({ persistent: ["COUNTER"], temporary: ["TEMP"], balances: [TOKEN] }, CONTRACT);
    const plain = parseKeyFile({ persistent: ["COUNTER"] }, CONTRACT);
    expect(withExtras.map(keyToBase64)).toEqual(plain.map(keyToBase64));
  });

  it("KS-07 still requires the persistent list and still validates the extra lists", () => {
    expect(() => parseKeyFile({ balances: [TOKEN] }, CONTRACT)).toThrow(/"persistent" must be an array/);
    expect(() => parseKeyFile({ persistent: [], temporary: ["BAD-NAME"] }, CONTRACT)).toThrow(/temporary\[0\]/);
  });
});
