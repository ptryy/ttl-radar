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
| `ledger-keys.ts` | `contractDataKey`, `instanceKey`, `codeKeyFromInstance`, `parseKeyFile`, `keyToBase64`, `keyFromBase64`, `dedupeKeys`, `keyBelongsToContract` | Key file format is in the README |
| `entry-state.ts` | `readEntryStates(rpc, keys)`, `readInstance(rpc, contractId)` | Pages the keys, rejects keys the RPC did not get asked for |
| `explorer-source.ts` | `fetchExplorerKeys(contractId, network, options?)` | Untrusted input: decodes every row, keeps persistent keys of this contract only, caps the row count |
| `restore-tx.ts` | `buildRestoreTx`, `simulateRestore` | One `RestoreFootprintOp` per transaction. The RPC footprint must be a subset of the requested keys |
| `planner.ts` | `createPlan(input)` | Steps 1 to 5. Never signs or sends |
| `plan-schema.ts` | `validatePlan(json)` | A plan file is untrusted input |
| `restorer.ts` | `runRestore(input)` | Step 6. Fee ceiling, resume by state, unsigned export |
| `signer.ts` | `loadSigner(input)` returns `{ publicKey, sign, redact }` | Reads `TTL_RADAR_SECRET` or `--secret-file`. The secret stays inside the signer and is never logged |
| `index.ts` | re-exports | Public API of the core package |

## Design choices

- **Key source.** The network cannot list a contract's keys. The key file is the main source. StellarExpert is a second source for keys only.
- **Packing.** First fit decreasing by the largest share of any limit. On lists of up to 40 items, a bounded search then tries to remove any batch above the lower bound. The result is checked against the lower bound. The lower bound is the largest of: entries over the entry limit, write bytes over the write limit, read bytes over the read limit, key bytes over the space left in one transaction. When the result equals the lower bound the split is proven to be the fewest. Otherwise the result reports `provenMinimal: false`.
- **Extend mode.** An extension puts keys in the read only footprint and rewrites no data. A testnet probe (`docs/probes.md`, "Extend footprint") showed 400 live entries accepted with 0 disk read bytes and 0 write bytes, and 401 refused. So the capacity of an extension is the footprint entry limit and the transaction size. Entry bytes are not counted, and the binding limit is named `footprintEntries` instead of `entries`. Restore keeps its own capacity: the lowest of the three entry limits, write bytes, read bytes and transaction size.
- **Resume.** No progress file. Every run reads the state from the network again. A second run sends only batches that still hold archived entries. Each transaction uses the account's next sequence number, so a transaction from an interrupted run and a new one cannot both succeed.
- **Fee ceiling.** Before each send the tool adds the fee already charged to the maximum fee of the next transaction. If the sum is over `--max-total-fee`, it stops before signing.
- **Keys.** The secret is read once into a `Keypair`. It is never printed, logged or written. Error messages pass through `signer.redact`.
