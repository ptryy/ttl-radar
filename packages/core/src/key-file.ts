// The key file: the main source of a contract's data keys, because the network cannot list them.
// Every value in it is untrusted input.
//
//   { "persistent": [ "SYMBOL", { "xdr": "<ScVal>" }, { "ledgerKey": "<LedgerKey>" } ],
//     "temporary":  [ same forms, for temporary entries ],
//     "balances":   [ "<token contract ID>", ... ] }
//
// `plan` reads only "persistent". `scan` reads all three.
import { xdr } from "@stellar/stellar-sdk";
import { assertContractId, contractDataKey, decodeXdr, dedupeKeys, keyBelongsToContract } from "./ledger-keys.js";

/** Most keys one key file may list. Bounds memory and RPC work on a hostile file. */
export const MAX_KEY_FILE_KEYS = 100_000;

const SYMBOL_PATTERN = /^[A-Za-z0-9_]{1,32}$/;
const KEY_FILE_FIELDS = new Set(["persistent", "temporary", "balances"]);

type Durability = "persistent" | "temporary";

export interface ScanKeyFile {
  /** Persistent contract data keys of the scanned contract. */
  persistent: xdr.LedgerKey[];
  /** Temporary contract data keys of the scanned contract. */
  temporary: xdr.LedgerKey[];
  /** Token contract IDs. Each one gives the balance key of the scanned contract in that token. */
  balances: string[];
}

function durabilityOf(durability: Durability): xdr.ContractDataDurability {
  return durability === "persistent" ? xdr.ContractDataDurability.persistent() : xdr.ContractDataDurability.temporary();
}

function parseKeyFileEntry(item: unknown, contractId: string, where: string, durability: Durability): xdr.LedgerKey {
  if (typeof item === "string") {
    if (!SYMBOL_PATTERN.test(item)) {
      throw new Error(`${where}: ${JSON.stringify(item)} is not a symbol (1 to 32 of A-Z a-z 0-9 _)`);
    }
    return contractDataKey(contractId, xdr.ScVal.scvSymbol(item), durabilityOf(durability));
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
    return contractDataKey(contractId, scVal, durabilityOf(durability));
  }
  const key = decodeXdr(record.ledgerKey, (buf) => xdr.LedgerKey.fromXDR(buf), `${where}.ledgerKey`);
  if (key.switch().value !== xdr.LedgerEntryType.contractData().value) {
    throw new Error(`${where}.ledgerKey is a ${key.switch().name} key, expected contract data`);
  }
  if (key.contractData().durability().value !== durabilityOf(durability).value) {
    throw new Error(
      durability === "persistent"
        ? `${where}.ledgerKey is not persistent, only persistent entries can be archived`
        : `${where}.ledgerKey is not temporary`,
    );
  }
  if (!keyBelongsToContract(key, contractId)) {
    throw new Error(`${where}.ledgerKey belongs to another contract, not ${contractId}`);
  }
  return key;
}

function optionalList(record: Record<string, unknown>, field: string): unknown[] {
  const value = record[field];
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new Error(`key file field "${field}" must be an array`);
  return value;
}

/**
 * Parses a key file for `scan`. Every list is optional. Keys are checked as in `parseKeyFile`,
 * and the three lists are returned without duplicates.
 */
export function parseScanKeyFile(json: unknown, contractId: string): ScanKeyFile {
  assertContractId(contractId);
  if (typeof json !== "object" || json === null || Array.isArray(json)) {
    throw new Error('key file must be a JSON object like { "persistent": [ ... ] }');
  }
  for (const field of Object.keys(json)) {
    if (!KEY_FILE_FIELDS.has(field)) throw new Error(`key file has an unknown field ${JSON.stringify(field)}`);
  }
  const record = json as Record<string, unknown>;
  const persistent = optionalList(record, "persistent");
  const temporary = optionalList(record, "temporary");
  const balances = optionalList(record, "balances");
  const total = persistent.length + temporary.length + balances.length;
  if (total > MAX_KEY_FILE_KEYS) {
    throw new Error(`key file lists ${total} keys, the limit is ${MAX_KEY_FILE_KEYS}`);
  }
  const tokens = balances.map((token, i) => {
    if (typeof token !== "string") throw new Error(`balances[${i}]: expected a token contract ID (C...)`);
    try {
      assertContractId(token);
    } catch {
      throw new Error(`balances[${i}]: ${JSON.stringify(token)} is not a contract ID`);
    }
    return token;
  });
  return {
    persistent: dedupeKeys(persistent.map((item, i) => parseKeyFileEntry(item, contractId, `persistent[${i}]`, "persistent"))),
    temporary: dedupeKeys(temporary.map((item, i) => parseKeyFileEntry(item, contractId, `temporary[${i}]`, "temporary"))),
    balances: [...new Set(tokens)],
  };
}

/**
 * Parses a key file for `plan`: { "persistent": [ ... ] } is required and only persistent keys are
 * returned, because only persistent entries can be archived. "temporary" and "balances" are checked
 * but do not change the result.
 */
export function parseKeyFile(json: unknown, contractId: string): xdr.LedgerKey[] {
  const parsed = parseScanKeyFile(json, contractId);
  if (!Array.isArray((json as Record<string, unknown>).persistent)) {
    throw new Error('key file field "persistent" must be an array');
  }
  return parsed.persistent;
}
