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

## Extend footprint

Question: which per-transaction limits bind an `ExtendFootprintTTLOp` that lists live entries in the read only footprint? A restore is bound by the disk read and write limits (200 entries). Since protocol 23 live entries are held in memory, so the disk read limits may not apply to an extension.

Date: 10 December 2026, on testnet (`https://soroban-testnet.stellar.org`). The network limits read at ledger 6,178,944 were: 200 disk read entries, 200,000 disk read bytes, 200 write entries, 132,096 write bytes, 400 footprint entries, 132,096 transaction bytes.

Method: `scripts/probe-extend-limits.mjs` simulates one `ExtendFootprintTTLOp` with `extendTo` 518,400 and the first N keys of the testnet contract `CCUKXV2E63U3LVREZWELPLT5QKBCYFCYOT4OAREFIA4RTJ66UUU7FOPF` (`Item(0)` to `Item(N-1)`, all live, see `evidence/sprint2/testnet-test-contracts.md`) in the read only footprint. The source account is the public key of the deployer, so no secret is needed. Nothing is signed or sent.

| Keys | Result | Disk read bytes | Write bytes | Read only / read write | Instructions | Resource fee (stroops) | Envelope bytes |
|---|---|---|---|---|---|---|---|
| 400 | success | 0 | 0 | 400 / 0 | 0 | 109,627,808 | 30,536 |
| 300 | success | 0 | 0 | 300 / 0 | 0 | 75,053,813 | 22,936 |
| 200 | success | 0 | 0 | 200 / 0 | 0 | 39,045,595 | 15,336 |
| 401 | error | not applicable | not applicable | not applicable | not applicable | not applicable | not applicable |

The error for 401 keys was: `the simulation read more than 400 ledger entries, the most a transaction's footprint may hold`.

Answer:

- An extension of 400 live entries is accepted although the disk read entry limit is 200. The simulation reports 0 disk read bytes and 0 write bytes, so the disk read and write limits do not apply to live entries.
- The footprint limit binds: 400 entries pass and 401 fail. The simulation keeps all keys in the read only footprint and leaves the read write footprint empty.
- Each key of this contract is 76 bytes, so 400 keys make a 30,536 byte envelope, far under the 132,096 byte limit. The transaction size binds only when keys are long, so the limit engine counts key bytes against it.
- The first 400 entries hold 121,600 bytes in total. That is below the 200,000 disk read byte limit, so this probe does not show whether a byte limit applies to live entries that total more. The limit engine does not count entry bytes for an extension. Run the probe again with larger live entries to check this.
- The resource fee grows with the number of keys (about 274,000 stroops per key at this target). It is mostly rent for the new TTL, and `extend` reads it from the simulation like `restore` does.
