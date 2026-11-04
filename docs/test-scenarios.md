# Test scenarios from the sprint 1 scope

Every commitment in the sprint 1 scope maps to at least one test id. Tests are written before the code they cover. A test id appears in the test name, for example `it("LE-03 packs by bytes when bytes bind")`.

## Deliverable 1: limit engine

Scope text: "reads the per-transaction limits from the network at run time and splits a list of ledger keys into the fewest transactions that fit every limit. Unit tested against recorded mainnet and testnet configs. No limit is hard-coded."

| Id | Scenario | Expected |
|---|---|---|
| NL-01 | Read limits from a recorded mainnet config response | All per-transaction limits are parsed from the config setting entries |
| NL-02 | Read limits from a recorded testnet config response | Same, with the testnet values |
| NL-03 | One config setting entry is missing from the response | Error that names the missing setting. No default value is used |
| NL-04 | Source scan for limit numbers | No file under `packages/*/src` contains 200, 132096, 200000 or 400 as a literal limit |
| LE-01 | 0 items | 0 batches, lower bound 0 |
| LE-02 | 450 small items, entries bind (200 per tx) | 3 batches, lower bound 3, proven minimal |
| LE-03 | Items whose bytes bind before the entry count does | Every batch stays under the write byte and read byte limits |
| LE-04 | Mixed sizes that a plain count split would break | Size-aware packing uses no more batches than the lower bound plus one, and fits every limit |
| LE-05 | One item larger than a per-transaction byte limit | Error that names the key and the limit |
| LE-06 | Footprint entry limit lower than the write entry limit | The lowest of the entry limits is used |
| LE-07 | Transaction size limit binds (many large keys) | Sum of key bytes plus overhead stays under the transaction size limit |
| LE-08 | Same input twice | Same batches in the same order (deterministic) |
| LE-09 | Packing is worse than the lower bound | Result reports both numbers and `provenMinimal: false` |
| LE-10 | Recorded mainnet config and recorded testnet config | The engine runs on both and every batch fits the config it was given |
| LE-11 | A 131,172-byte contract code entry on each recorded config | It fits one transaction, with or without a margin |
| LE-12 | Two 65,000-byte entries with a margin set | `provenMinimal` is measured against the network limits, so it is false when the margin adds a batch |
| LE-13 | Entry data size from the RPC | Counted as a full ledger entry, 8 bytes more |
| LE-14 | Odd prime limits no source file could hold | Every batch obeys them |
| LE-15 | Six large entries where first fit decreasing needs one batch too many | The bounded search on short lists reaches the lower bound |

## Deliverable 2: `plan`

Scope text: "Input: a contract ID and a key file, or the entry list from the StellarExpert API. Output: which entries are archived, how many transactions the restore needs, the keys in each, and the simulated fee of each, as a table and as JSON. Entries that are already live are skipped. Read only, nothing is signed."

| Id | Scenario | Expected |
|---|---|---|
| KF-01 | Key file with symbol strings and ScVal XDR values | Each becomes a persistent contract data ledger key of the contract |
| KF-02 | Key file with a full ledger key XDR | The key is used as given if it belongs to the contract |
| KF-03 | Key file with an invalid entry, a ledger key of another contract, or a duplicate | Clear error for invalid and foreign keys. Duplicates are removed |
| KF-04 | Any contract ID | The instance key and the code key are added without a key file entry |
| EX-01 | StellarExpert returns a page of persistent and temporary entries | Only persistent keys are kept |
| EX-02 | StellarExpert returns keys of another contract, bad XDR, or more rows than the cap | Those rows are dropped or the run stops with an error. Explorer TTL data is never used |
| EX-03 | StellarExpert is down | Error that suggests the key file |
| ST-01 | RPC returns live, archived and missing entries | Each key gets the right status |
| ST-02 | RPC returns a key that was not requested | The response is rejected |
| ST-03 | More than one RPC page of keys | Keys are read in pages and every key gets a status |
| PL-01 | Contract with archived and live entries | Live entries are listed as skipped. Only archived entries are packed |
| PL-02 | Plan output | JSON has the network, contract, limits, lower bound, transactions with keys and simulated fee, and the total fee |
| PL-03 | Every batch is simulated | Each transaction in the plan has a simulated resource fee from RPC |
| PL-04 | Simulation rejects a batch for resources | The batch is split and simulated again |
| PL-05 | Plan run | No transaction is signed or sent (the fake RPC fails the test if `sendTransaction` is called) |
| PL-06 | RPC on the wrong network | The run stops before any read, because the passphrase does not match |
| PL-07 | Nothing archived | Plan with 0 transactions and a clear message |
| CL-01 | `plan` table output | Table shows the transaction count, the entries per transaction, the fee per transaction and the total |
| CL-02 | `plan --json <file>` | The file is valid plan JSON that `restore` accepts |

## Deliverable 3: `restore`

Scope text: "Each transaction is simulated again right before sending, then signed with a local key or exported as unsigned XDR for an external signer. `--max-total-fee` stops the run at a set cost. A second run continues from the first entry that is still archived."

| Id | Scenario | Expected |
|---|---|---|
| RS-01 | Restore a plan with 3 transactions | 3 transactions sent in order, each simulated right before sending |
| RS-02 | Entry state is read again before each transaction | Entries that became live are dropped. A batch with nothing left is skipped |
| RS-03 | `--max-total-fee` lower than the plan total | The run stops before the transaction that would pass the ceiling. Nothing over the ceiling is ever signed |
| RS-04 | Second run after a stop | It sends only the batches whose entries are still archived |
| RS-05 | Second run after a full restore | It sends nothing |
| RS-06 | A transaction fails on the network | The run stops, reports the failure, and a second run continues |
| RS-07 | `--unsigned` | Each transaction is written as XDR with its order and sequence number. Nothing is signed or sent |
| RS-08 | The plan file was edited (wrong network, bad keys, keys of another contract) | The plan is rejected |
| RS-09 | Fee charged is checked after each transaction | The total uses the fee the network charged |
| SG-01 | Secret from `TTL_RADAR_SECRET` or `--secret-file` | The key signs the transaction |
| SG-02 | Any output, log, error or file written | It never contains the secret |
| SG-03 | Secret file readable by other users | Warning, and the run continues only on a private file |

## Deliverable 4: live-network tests

Scope text: "Testnet: a contract with more archived entries than one transaction can restore, planned and restored end to end. Mainnet: a plan for an existing contract with archived entries, and at least one restore. Transaction hashes and the plan JSON are committed to the repository."

| Id | Scenario | Expected |
|---|---|---|
| LV-01 | Testnet contracts with 450 entries each, deployed by `scripts/deploy-test-contracts.sh` | Contract ids and write hashes in `evidence/` |
| LV-02 | Testnet plan and restore once the entries archive | More than one transaction, each hash in `evidence/`, a second run sends nothing |
| LV-03 | Mainnet plan on an existing contract with archived entries | Plan JSON in `evidence/` |
| LV-04 | Mainnet restore | At least one hash in `evidence/`, sent by the maintainer from the prepared unsigned XDR or a local key |
