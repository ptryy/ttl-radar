// Ledger key helpers and the key file parser. Every key file value is untrusted input.
// Enums are compared by .value, not by identity: the SDK ships a CJS and an ESM build, and a
// value made by one build is a different object from the same enum member of the other build.
import { Address, StrKey, xdr } from "@stellar/stellar-sdk";

/** Most keys one key file may list. Bounds memory and RPC work on a hostile file. */
export const MAX_KEY_FILE_KEYS = 100_000;

const SYMBOL_PATTERN = /^[A-Za-z0-9_]{1,32}$/;
const BASE64_PATTERN = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;
const KEY_FILE_FIELDS = new Set(["persistent"]);

export function assertContractId(contractId: string): void {
  if (typeof contractId !== "string" || !StrKey.isValidContract(contractId)) {
    throw new Error(`invalid contract ID: ${JSON.stringify(contractId)}`);
  }
}

/**
 * Decodes XDR base64 and checks that encoding the result gives the same bytes,
 * so trailing bytes or a non canonical encoding are rejected.
 */
function decodeXdr<T extends { toXDR(): Buffer }>(
  input: unknown,
  decode: (buf: Buffer) => T,
  what: string,
): T {
  if (typeof input !== "string" || input.length === 0 || !BASE64_PATTERN.test(input)) {
    throw new Error(`${what} is not base64 XDR`);
  }
  const buf = Buffer.from(input, "base64");
  let value: T;
  try {
    value = decode(buf);
  } catch {
    throw new Error(`${what} is not valid XDR`);
  }
  if (!value.toXDR().equals(buf)) throw new Error(`${what} has trailing or non canonical bytes`);
  return value;
}

export function contractDataKey(
  contractId: string,
  scVal: xdr.ScVal,
  durability: xdr.ContractDataDurability = xdr.ContractDataDurability.persistent(),
): xdr.LedgerKey {
  assertContractId(contractId);
  return xdr.LedgerKey.contractData(
    new xdr.LedgerKeyContractData({
      contract: new Address(contractId).toScAddress(),
      key: scVal,
      durability,
    }),
  );
}

export function instanceKey(contractId: string): xdr.LedgerKey {
  return contractDataKey(contractId, xdr.ScVal.scvLedgerKeyContractInstance());
}

/**
 * Code key of a contract, read from its instance entry. A Wasm contract gives a
 * contract code key. A Stellar asset contract has no code entry and gives undefined.
 */
export function codeKeyFromInstance(entryData: xdr.LedgerEntryData): xdr.LedgerKey | undefined {
  if (entryData.switch().value !== xdr.LedgerEntryType.contractData().value) {
    throw new Error("entry is not contract data, so it is not a contract instance");
  }
  const val = entryData.contractData().val();
  if (val.switch().value !== xdr.ScValType.scvContractInstance().value) {
    throw new Error("contract data entry does not hold a contract instance");
  }
  const executable = val.instance().executable();
  if (executable.switch().value === xdr.ContractExecutableType.contractExecutableStellarAsset().value) {
    return undefined;
  }
  if (executable.switch().value === xdr.ContractExecutableType.contractExecutableWasm().value) {
    return xdr.LedgerKey.contractCode(new xdr.LedgerKeyContractCode({ hash: executable.wasmHash() }));
  }
  throw new Error(`unknown contract executable type ${executable.switch().name}`);
}

export function keyToBase64(key: xdr.LedgerKey): string {
  return key.toXDR("base64");
}

export function keyFromBase64(base64: string): xdr.LedgerKey {
  return decodeXdr(base64, (buf) => xdr.LedgerKey.fromXDR(buf), "ledger key");
}

/** Removes repeated keys and keeps the first occurrence of each, in order. */
export function dedupeKeys(keys: readonly xdr.LedgerKey[]): xdr.LedgerKey[] {
  const seen = new Set<string>();
  const out: xdr.LedgerKey[] = [];
  for (const key of keys) {
    const b64 = keyToBase64(key);
    if (seen.has(b64)) continue;
    seen.add(b64);
    out.push(key);
  }
  return out;
}

/**
 * True when the key is a contract data key (any durability) owned by the contract.
 * Contract code keys are shared by hash and are never owned by one contract, so they give false.
 */
export function keyBelongsToContract(key: xdr.LedgerKey, contractId: string): boolean {
  assertContractId(contractId);
  if (key.switch().value !== xdr.LedgerEntryType.contractData().value) return false;
  try {
    return Address.fromScAddress(key.contractData().contract()).toString() === contractId;
  } catch {
    return false;
  }
}

function parseKeyFileEntry(item: unknown, contractId: string, where: string): xdr.LedgerKey {
  if (typeof item === "string") {
    if (!SYMBOL_PATTERN.test(item)) {
      throw new Error(`${where}: ${JSON.stringify(item)} is not a symbol (1 to 32 of A-Z a-z 0-9 _)`);
    }
    return contractDataKey(contractId, xdr.ScVal.scvSymbol(item));
  }
  if (typeof item !== "object" || item === null || Array.isArray(item)) {
    throw new Error(`${where}: expected a symbol string, { "xdr": ... } or { "ledgerKey": ... }`);
  }
  const fields = Object.keys(item);
  if (fields.length !== 1 || (fields[0] !== "xdr" && fields[0] !== "ledgerKey")) {
    throw new Error(`${where}: object must have exactly one field, "xdr" or "ledgerKey"`);
  }
  const record = item as Record<string, unknown>;
  if (fields[0] === "xdr") {
    const scVal = decodeXdr(record.xdr, (buf) => xdr.ScVal.fromXDR(buf), `${where}.xdr (ScVal)`);
    return contractDataKey(contractId, scVal);
  }
  const key = decodeXdr(record.ledgerKey, (buf) => xdr.LedgerKey.fromXDR(buf), `${where}.ledgerKey`);
  if (key.switch().value !== xdr.LedgerEntryType.contractData().value) {
    throw new Error(`${where}.ledgerKey is a ${key.switch().name} key, expected contract data`);
  }
  if (key.contractData().durability().value !== xdr.ContractDataDurability.persistent().value) {
    throw new Error(`${where}.ledgerKey is not persistent, only persistent entries can be archived`);
  }
  if (!keyBelongsToContract(key, contractId)) {
    throw new Error(`${where}.ledgerKey belongs to another contract, not ${contractId}`);
  }
  return key;
}

/**
 * Parses a key file: { "persistent": [ "SYMBOL", { "xdr": "<ScVal>" }, { "ledgerKey": "<LedgerKey>" } ] }.
 * Returns persistent contract data keys of the contract with duplicates removed.
 */
export function parseKeyFile(json: unknown, contractId: string): xdr.LedgerKey[] {
  assertContractId(contractId);
  if (typeof json !== "object" || json === null || Array.isArray(json)) {
    throw new Error('key file must be a JSON object like { "persistent": [ ... ] }');
  }
  for (const field of Object.keys(json)) {
    if (!KEY_FILE_FIELDS.has(field)) throw new Error(`key file has an unknown field ${JSON.stringify(field)}`);
  }
  const list = (json as Record<string, unknown>).persistent;
  if (!Array.isArray(list)) throw new Error('key file field "persistent" must be an array');
  if (list.length > MAX_KEY_FILE_KEYS) {
    throw new Error(`key file lists ${list.length} keys, the limit is ${MAX_KEY_FILE_KEYS}`);
  }
  return dedupeKeys(list.map((item, i) => parseKeyFileEntry(item, contractId, `persistent[${i}]`)));
}
