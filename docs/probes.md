# Probes

Facts about the live network and outside APIs that the code depends on. Each probe lists the date, the request and the answer, so it can be run again after a protocol upgrade.

## Probe 1

Question: what does RPC `getLedgerEntries` return for an archived persistent entry since protocol 23? Is the entry returned with an old `liveUntilLedgerSeq`, or left out?

Date: 29 October 2026, on testnet (`https://soroban-testnet.stellar.org`, protocol 29, latest ledger 5,452,463).

Method: Horizon gave the contracts called in ledgers 4,800,000 to 5,200,000. One `getLedgerEntries` call asked for the instance entry of each of the 28 contracts found. Four of them were archived.

| Contract | `lastModifiedLedgerSeq` | `liveUntilLedgerSeq` in the raw JSON |
|---|---|---|
| `CDRNJW3G24J4OJANZYQULS5RXALZYD4WMAGR3IC2ZRWW2QWIVWXQDGKA` | 5,000,013 | 0 |
| `CAE3U7JKESRWZHPEQ72DVNGOQ6WPA7HSPQZL5YV46NPCE4TMUPAGYMEC` | 3,964,034 | 0 |
| `CBKZPB24GIEM4GZOQYJY2FLW637KI33O43GQJ5ELC5RMYYQIRD253K6G` | 5,055,289 | 0 |
| `CDLQ7C3W2T4RUL2H743LAKVREIUKUKFTNPHHXNWWLQ6F7PAKZL462XVI` | 5,110,308 | 0 |

For comparison, the live instance of `CACMNZBRXBK4ZSP5ARZAIRFANQ3NRMQUJQQNNLFGEJ3FKQ2U5NFU2NL6` came back with `liveUntilLedgerSeq` 5,573,270. A key that was never written (symbol `NOPE_NEVER` in the same contract) came back as nothing: the `entries` list was empty.

Answer:

- An archived persistent entry is returned, with its full entry XDR and its last modified ledger. The RPC sets `liveUntilLedgerSeq` to 0. It does not send the old TTL.
- A key that does not exist is left out of the response.
- `readEntryStates` therefore marks an entry archived when it is returned with `liveUntilLedgerSeq` below the latest ledger (0 counts), and missing when it is not returned. Both rules also cover an RPC that would return the old TTL instead of 0.
- The instance entry of an archived contract is returned too, so the code key can still be read from it.

Entry size: the RPC `xdr` field is the `LedgerEntryData`. The SDK exposes it as `val`. The full `LedgerEntry` adds `lastModifiedLedgerSeq` (4 bytes) and `ext` (4 bytes for v0), so it is 8 bytes longer. For the archived instance above, `LedgerEntryData` is 732 bytes and the full `LedgerEntry` is 740 bytes. `entryBytes` in `EntryState` is the full `LedgerEntry` size, because the network counts read and write bytes on the full entry.

## StellarExpert

Endpoint: `GET {base}/contract-state/{contractId}`, with `{base}` `https://api.stellar.expert/explorer/public` or `https://api.stellar.expert/explorer/testnet`. The API documentation does not list this endpoint. The StellarExpert web app calls it on the contract storage page (`views/explorer/contract/contract-data-entries-view.js` in `stellar-expert/stellar-expert-explorer`). The path `/contract/{id}/storage` returns 404.

Query parameters:

| Parameter | Meaning |
|---|---|
| `order` | `asc` or `desc` |
| `limit` | Rows per page. Values over 200 are cut to 200 |
| `cursor` | The `paging_token` of the last row of the previous page |
| `durability` | Optional filter: `persistent`, `temporary` or `instance` |

Response: `{ "_links": { "self", "prev", "next" }, "_embedded": { "records": [ ... ] } }`. Each record has:

| Field | Content |
|---|---|
| `key` | The data key as `ScVal` XDR base64, not a full `LedgerKey` |
| `keyHash` | Hash of the key, base64. Rows are ordered by it |
| `owner` | Contract ID |
| `value` | The stored value as `ScVal` XDR base64 |
| `durability` | `persistent`, `temporary` or `instance` |
| `ttl` | Live until ledger, as the explorer last saw it |
| `expired` | Optional, true when the explorer thinks the entry has expired |
| `updated` | Unix time of the last change |
| `paging_token` | Cursor for the next page, equal to `keyHash` |

The end of the list is a page with no records. Checked on 29 October 2026 with the testnet contract `CACMNZBRXBK4ZSP5ARZAIRFANQ3NRMQUJQQNNLFGEJ3FKQ2U5NFU2NL6` (`limit=500` returned 200 rows). The API is behind Cloudflare and answers HTTP 429 (error 1015) after a burst of about ten fast requests.

`fetchExplorerKeys` uses only `owner`, `durability`, `key` and `paging_token`. It rebuilds each `LedgerKey` from the contract ID and the key, and ignores `ttl`, `expired` and `value`. Entry state always comes from the RPC.
