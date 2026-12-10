# Architecture

TTL Radar is a command-line tool with two packages. `packages/core` holds all logic. `packages/cli` parses arguments and prints results. There is no server and no database.

## Flow

1. Read the limits. `readNetworkLimits` asks the RPC for the config setting entries and builds `NetworkLimits`. No limit is written in the code.
2. Collect the keys. The key file, or StellarExpert with `--from-explorer`, gives the contract data keys. The instance key comes from the contract ID. The code key comes from the instance entry.
3. Check the state. `readEntryStates` asks the RPC for every key. An entry whose `liveUntilLedgerSeq` is lower than the latest ledger is archived. Live entries are skipped. The tool never trusts explorer data for this step.
4. Split. `packRestore` puts the archived entries into the fewest transactions that fit every limit and reports the lower bound. `packExtend` does the same for live entries that need a longer TTL.
5. Price. Each batch is built as a `RestoreFootprintOp` transaction and simulated. A batch that the simulation rejects for resources is split in two and simulated again.
6. Execute (`restore` only). Before each transaction the tool reads the state of its keys again, drops the live ones, simulates again, checks the fee ceiling, signs or exports, sends, and waits for the result.

## Modules in `packages/core/src`

| File | Exports | Notes |
|---|---|---|
| `types.ts` | shared types | All modules code against these |
| `network-presets.ts` | `NETWORKS`, `resolveNetwork(name, rpcUrl?)` | Passphrase from the SDK `Networks` constants, default RPC URL, StellarExpert base URL |
| `network-limits.ts` | `readNetworkLimits(rpc)`, `parseNetworkLimits(entries, ledgerSeq)`, `MissingConfigSettingError` | Config setting ids are named through `xdr.ConfigSettingId`, never as numbers |
| `limit-engine.ts` | `packRestore`, `packExtend`, `restoreLowerBound`, `extendLowerBound` (all take `items, limits, options?`), `EntryTooLargeError` | Pure, no network. Restore and extend share one algorithm |
| `limit-capacity.ts` | `capacityOf(mode, limits, options?, raw?)` | Room in one transaction for each mode, and the check of the limits the mode reads |
| `ledger-keys.ts` | `contractDataKey`, `instanceKey`, `codeKeyFromInstance`, `keyToBase64`, `keyFromBase64`, `dedupeKeys`, `keyBelongsToContract` | Key helpers, no file parsing |
| `key-file.ts` | `parseKeyFile`, `parseScanKeyFile` | Key file format is in the README. `plan` uses the persistent list only, `scan` uses all three lists |
| `balance-keys.ts` | `balanceKey(token, holder)` | `Vec[Symbol("Balance"), Address]` in the token contract, the Stellar Asset Contract layout |
| `indexer-source.ts` | `fetchIndexerKeys(url, contractId, options?)`, `checkIndexerUrl` | Untrusted input: https only (http for localhost), timeout, size cap, no redirects, same validation as a key file |
| `archive-probe.ts` | `probeZeroTtl(rpc, passphrase, keys)` | Simulates a restore to tell live from archived when the RPC reports TTL 0. Never signs or sends |
| `scanner.ts` | `scanContract(input)`, `sortEntries`, `summarize` | Reads every entry in one pass, judges all rows against one latest ledger, sorts by urgency |
| `scan-types.ts` | `ScanResult`, `ScanEntry`, `LEDGER_SECONDS` and the state lists | The shape of the scan JSON |
| `scan-schema.ts` | `validateScan(json)` | A scan file is untrusted input. Matches `docs/scan-schema.json` |
| `scan-format.ts` | `formatScanTable`, `scanToJson` | Terminal table with a summary line, and the JSON text |
| `check-levels.ts` | `evaluateCheck(scan, thresholds)`, `entryLevel`, `validateThresholds`, `exitCodeFor` | Pure. Turns a scan into levels and the exit code. Equal to a threshold counts as crossed |
| `check-format.ts` | `formatCheckTable`, `checkToJson` | Terminal table of the crossed entries and the JSON text of `check --json` |
| `alert-payload.ts` | `buildAlertPayload`, `formatAlertText` | The webhook JSON and the Telegram text, built from one payload |
| `alert-state.ts` | `decideAlert(previous, result)`, `parseAlertState`, `stateFromResult` | The repeat-alert hold. A state file is untrusted input, a corrupt or foreign one counts as empty |
| `entry-state.ts` | `readEntryStates(rpc, keys)`, `readInstance(rpc, contractId)` | Pages the keys, rejects keys the RPC did not get asked for |
| `explorer-source.ts` | `fetchExplorerKeys(contractId, network, options?)` | Untrusted input: decodes every row, keeps persistent keys of this contract only, caps the row count |
| `restore-tx.ts` | `buildRestoreTx`, `simulateRestore` | One `RestoreFootprintOp` per transaction. The RPC footprint must be a subset of the requested keys |
| `planner.ts` | `createPlan(input)` | Steps 1 to 5. Never signs or sends |
| `plan-schema.ts` | `validatePlan(json)` | A plan file is untrusted input |
| `restorer.ts` | `runRestore(input)` | Step 6. Fee ceiling, resume by state, unsigned export |
| `signer.ts` | `loadSigner(input)` returns `{ publicKey, sign, redact }` | Reads `TTL_RADAR_SECRET` or `--secret-file`. The secret stays inside the signer and is never logged |
| `state-archival.ts` | `readStateArchival(rpc)`, `parseStateArchival(entries, ledgerSeq)` | Reads `max_entry_ttl` and the minimum persistent TTL, named through `xdr.ConfigSettingId` |
| `extend-target.ts` | `resolveTarget(flag, maxEntryTtl, now)`, `ledgersToDays` | Days, ledgers or date to ledgers. Refuses 0 or less and anything above the ceiling |
| `extend-tx.ts` | `buildExtendTx`, `simulateExtend` | One `ExtendFootprintTTLOp` per transaction. The RPC footprint must be read only, a subset of the requested keys, with an empty read write part |
| `extend-types.ts` | `ExtendPlan`, `EXTEND_SCHEMA_ID` | The shape of the extend plan JSON |
| `extend-planner.ts` | `createExtendPlan(input)`, `classifyEntries` | Reads entries with `scanContract`, sorts out the skip lists, packs with `packExtend`, prices each batch. Never signs or sends |
| `extend-recheck.ts` | `keysStillNeedingExtension` | Reads a batch again before it is sent and keeps the entries that are live and below the target |
| `extend-runner.ts` | `runExtend(input)` | Fee ceiling, resume by state, sign and send |
| `extend-format.ts` | `formatExtendPlan`, `extendPlanToJson` | Terminal table and JSON text |
| `submit-and-wait.ts` | `submitAndWait`, `errorText` | Sends a signed transaction and polls for the result. Shared by `restore` and `extend` |
| `index.ts` | re-exports | Public API of the core package |

## Scan flow

1. Check that the RPC is on the requested network.
2. Read the instance, derive the code key, and merge the keys of every source: key file, indexer, StellarExpert, and the balance keys built from the token list.
3. Read all keys in one pass, so every row is judged against the same latest ledger.
4. Judge each row: live, archived (persistent below the latest ledger), expired (temporary below it), missing, or ttl-unknown.
5. For persistent entries that came back with TTL 0, simulate a restore to tell archived from live. If the simulation fails, the state stays ttl-unknown.
6. Sort by urgency and write the table and the optional JSON.

## Check flow

1. Validate the options and read the Telegram settings before any network call. The bot token is registered for redaction first.
2. Run the scan flow above.
3. Give every entry a level and the contract the worst level.
4. With a channel set, compare the result with the state file. Send only when the level, the crossed keys or a key's level changed, or when everything cleared.
5. Deliver to the webhook and to Telegram (`packages/cli/src/notifiers.ts`). Each call has a 10 second timeout, refuses redirects and never prints its URL.
6. Write the state file after every delivery worked, through a temporary file and a rename. Exit 0, 2 or 3 from the level, or 1 when an alert failed and the level alone would have given 0.

## Extend flow

1. Read the state archival settings and resolve the target to ledgers. A target past the ceiling stops here, before any entry is read.
2. Read every entry with the scan code. Balances, archived, expired, missing and entries already near the target go to the skip lists. The window is `--skip-within`: by default 0 for a date target, else the smaller of one day and a tenth of the target.
3. Split the rest with `packExtend` and simulate each batch with `extendTo` set to the target. A batch rejected for resources is split in two.
4. With `--dry-run`, print and stop. Otherwise, before each transaction, read its keys again, drop the ones that are done, simulate again, check the fee ceiling, sign, send and wait.

## Design choices

- **Key source.** The network cannot list a contract's keys. The key file is the main source. StellarExpert is a second source for keys only.
- **Packing.** First fit decreasing by the largest share of any limit. On lists of up to 40 items, a bounded search then tries to remove any batch above the lower bound. The result is checked against the lower bound. The lower bound is the largest of: entries over the entry limit, write bytes over the write limit, read bytes over the read limit, key bytes over the space left in one transaction. When the result equals the lower bound the split is proven to be the fewest. Otherwise the result reports `provenMinimal: false`.
- **Extend mode.** An extension puts keys in the read only footprint and rewrites no data. A testnet probe (`docs/probes.md`, "Extend footprint") showed 400 live entries accepted with 0 disk read bytes and 0 write bytes, and 401 refused. So the capacity of an extension is the footprint entry limit and the transaction size. Entry bytes are not counted, and the binding limit is named `footprintEntries` instead of `entries`. Restore keeps its own capacity: the lowest of the three entry limits, write bytes, read bytes and transaction size.
- **Resume.** No progress file. Every run reads the state from the network again. A second run sends only batches that still hold archived entries. Each transaction uses the account's next sequence number, so a transaction from an interrupted run and a new one cannot both succeed.
- **Fee ceiling.** Before each send the tool adds the fee already charged to the maximum fee of the next transaction. If the sum is over `--max-total-fee`, it stops before signing.
- **Keys.** The secret is read once into a `Keypair`. It is never printed, logged or written. Error messages pass through `signer.redact`.
