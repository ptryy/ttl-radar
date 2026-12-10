# Extend plan JSON

`ttl-radar extend --dry-run --json plan.json` writes this file. It is a record of the plan. `extend` does not read it back: every run plans again from the network state.

Fees are whole stroops (1 XLM is 10,000,000 stroops) written as decimal strings. Ledger keys are XDR in base64.

| Field | Meaning |
|---|---|
| `schema` | Always `"ttl-radar/extend-plan"` |
| `version` | Always `1`. A change that breaks readers raises it |
| `network`, `networkPassphrase`, `contractId` | What was planned |
| `createdAt` | When the plan was made, ISO 8601 |
| `latestLedger` | Ledger the entries were read at |
| `ledgerSeconds` | Seconds per ledger used for dates, 5 |
| `keySources` | `key-file`, `indexer`, `stellar-expert` or `contract-only` |
| `source` | Account the simulations used |
| `target.requested` | The flag as written, for example `days 30` |
| `target.ledgers` | The `extendTo` of every transaction: ledgers from the ledger it runs in |
| `target.liveUntilLedger` | `latestLedger` plus `target.ledgers`. This is a lower bound: a transaction that runs later lives its entries until the ledger it runs in plus `target.ledgers` |
| `target.skipWithinLedgers` | The `--skip-within` window in ledgers. Default 0 for `--target-date`, else the smaller of one day and a tenth of the target |
| `target.nearTargetLedger` | `liveUntilLedger` minus `skipWithinLedgers`. Entries live until this ledger or later count as done |
| `target.approxDate` | Estimated date of that ledger, ISO 8601 |
| `target.maxEntryTtl`, `target.minPersistentTtl` | State archival settings read from the network |
| `limits` | The per-transaction limits read from the network |
| `summary` | `keysChecked`, `toExtend`, `transactions`, `lowerBound`, `provenMinimal`, `bindingLimit`, `totalFee` |
| `skipped` | Lists of keys left out: `alreadyNearTarget`, `archived`, `expired`, `missing`, `balances`, `unconfirmed`, `droppedBySimulation` |
| `transactions` | One item per transaction: `index`, `keys`, `entries`, `resourceFee`, `inclusionFee`, `totalFee` |

`summary.bindingLimit` is `footprintEntries` when the entry count in the footprint sets the number of transactions, or `txSize` when long keys do. An extension reads no entry data from disk, so the byte totals of a restore plan do not appear here.

## Fee ceiling in the run report

When `--max-total-fee` stops a run, the report holds `stoppedByFeeCeiling` with `countedFee`, `nextMaxFee` and `maxTotalFee`, in stroops. `countedFee` is what the ceiling counts so far. On mainnet every sent transaction counts at the most it could cost, so it can be higher than the fee the network charged. The run stops when `countedFee` plus `nextMaxFee` is above `maxTotalFee`.
