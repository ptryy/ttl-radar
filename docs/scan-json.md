# Scan JSON

`ttl-radar scan --json <file>` writes the result as JSON. `--json -` writes it to standard output and moves the table to standard error. The shape is fixed by `docs/scan-schema.json` (JSON Schema draft 2020-12). Another command can read the file with `validateScan` from the core package, which checks every field below and returns an object with only the known fields.

The `version` field is 1. A change that removes or renames a field raises it.

## Top level

| Field | Type | Meaning |
|---|---|---|
| `schema` | string | Always `ttl-radar/scan` |
| `version` | integer | Always 1 |
| `network` | string | `mainnet` or `testnet` |
| `contractId` | string | The scanned contract |
| `latestLedger` | integer | The latest ledger the RPC reported. Every TTL below is measured against it |
| `scannedAt` | string | Time of the scan, ISO 8601 UTC |
| `ledgerSeconds` | integer | Average seconds per ledger, always 5. It is a constant, so `ttlDays` is an estimate |
| `keySources` | string list | Where the data keys came from: `key-file`, `indexer`, `stellar-expert`, or `contract-only` when no source was given |
| `summary` | object | Counts of entries by state, see below |
| `entries` | list | One row per entry, sorted by urgency |

## Summary

`entries` is the number of rows. `live`, `archived`, `expired`, `missing` and `ttlUnknown` count the rows in each state, and they add up to `entries`.

## Entry

| Field | Type | Meaning |
|---|---|---|
| `kind` | string | `instance`, `code`, `data`, or `balance` |
| `durability` | string | `persistent` or `temporary`. Instance, code and balance entries are persistent |
| `state` | string | See the states below |
| `liveUntilLedgerSeq` | integer or null | The TTL as the RPC reported it. Null when the entry is missing. 0 when the RPC reported 0 |
| `ttlLedgers` | integer or null | `liveUntilLedgerSeq` minus `latestLedger`. 0 or negative when the entry is not live. Null when the state is `missing` or `ttl-unknown` |
| `ttlDays` | number or null | `ttlLedgers` times `ledgerSeconds` divided by 86,400, with one decimal. Null when `ttlLedgers` is null |
| `key` | string | The ledger key, XDR in base64. The table shows a short form, the JSON always holds the full key |
| `contract` | string | The contract that owns the entry. For a balance this is the token contract. For a code entry it is the scanned contract that uses the code |
| `note` | string, optional | Why the state is what it is, when the RPC answer needed interpretation |

## Entry kinds

- `instance`: the contract's instance entry. It is always listed.
- `code`: the contract code entry, found from the instance. A Stellar Asset Contract has none.
- `data`: a contract data key from a key source.
- `balance`: the entry in a token contract that holds the balance of the scanned contract, with the key `Vec[Symbol("Balance"), Address(<scanned contract>)]`. This is the layout of the Stellar Asset Contract. Tokens with another layout can be scanned on their own, with their keys listed as persistent keys.

## States

| State | Meaning |
|---|---|
| `live` | `liveUntilLedgerSeq` is above 0 and not below `latestLedger` |
| `archived` | A persistent entry whose TTL is below `latestLedger`. It can be restored. An entry the RPC returns with TTL 0 is `archived` only when a restore simulation confirms it (see below) |
| `expired` | A temporary entry whose TTL is below `latestLedger`. It is gone and cannot be restored |
| `missing` | The RPC returned nothing for the key |
| `ttl-unknown` | The entry exists but its TTL could not be read. See below |

## TTL 0 from the RPC

Since protocol 23 an archived persistent entry comes back from `getLedgerEntries` with `liveUntilLedgerSeq` 0. The same call can also return 0 for a live persistent entry (stellar-rpc issue 990, https://github.com/stellar/stellar-rpc/issues/990). So 0 alone does not say which one it is.

For persistent keys that come back with 0, `scan` simulates one `RestoreFootprintOp` with those keys, in batches within the network's entry limit per transaction. The transaction is never signed or sent. The source is a fixed public key with sequence 0, because simulation does not load the source account. The RPC keeps archived keys in the footprint and drops live ones:

- Kept in the footprint: `archived`, with a note.
- Dropped: `ttl-unknown`, with the note `RPC returned TTL 0 for a live entry (stellar-rpc issue 990)`.
- The simulation failed: `ttl-unknown`, with the note `TTL 0, live or archived could not be confirmed`. The tool never guesses `archived`.

A temporary entry with TTL 0 cannot be probed, because restore does not apply to temporary entries. It is `ttl-unknown` with a note.

## Sort order

1. `archived`, then `expired`, then `missing`, each by key.
2. `ttl-unknown`, by key.
3. `live`, by `ttlLedgers` ascending, ties by key.
