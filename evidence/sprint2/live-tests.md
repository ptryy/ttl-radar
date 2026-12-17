# Live tests of scan, check and extend

Run on 10 December 2026 with the CLI from `main`, which has the `scan`, `check` and `extend` commands. Testnet runs used the default testnet RPC and mainnet runs used the default mainnet RPC. The scan and check runs were read-only on both networks. Only the testnet extend run below signed and sent transactions (2 on testnet). Nothing was sent on mainnet. No real Telegram or external webhook was called. The webhook test used a small receiver on `127.0.0.1`.

Files are in `evidence/sprint2/scan/` and `evidence/sprint2/check/`. Each scan JSON was read back with `validateScan` from the core package, and all four passed.

## Contracts

The two testnet contracts are described in [testnet-test-contracts.md](testnet-test-contracts.md): IDs, entry counts, the date they archive and every deploy hash.

| Name | Network | Contract ID | Key file |
|---|---|---|---|
| extend-big | testnet | `CCUKXV2E63U3LVREZWELPLT5QKBCYFCYOT4OAREFIA4RTJ66UUU7FOPF` | `evidence/sprint2/keys/extend-big.keys.json` |
| check-soon | testnet | `CBTY5LMGV77MIZXFWPYVJCTXESPHCGP2TG5AB6GHAF3MYHCUKXCX6PLA` | `evidence/sprint2/keys/check-soon.keys.json` |
| CBM57K | mainnet | `CBM57KNFJGVXBCZWBZZRDAOBZVSCOTSEWWQ4RIIAM2GCX3LHCVMFWCHI` | `evidence/plans/cbm57k-mainnet-keys.json` |
| CB23WR | mainnet | `CB23WRDQWGSP6YPMY4UV5C4OW5CBTXKYN3XEATG7KJEZCXMJBYEHOUOV` | `evidence/sprint2/keys/cb23wr-mainnet.keys.json` |

The CB23WR key file was built from the 4,411 keys of the mainnet plan in `evidence/plans/cb23wr-mainnet-plan.json` (the keys of its 22 transactions plus the skipped ones), written as `ledgerKey` items. The plan holds the instance and the data keys only, so the scan shows no `code` row for this contract.

## Scan results

Command: `scan <CONTRACT_ID> --network <network> --keys <key file> --json <file>`. The table output is saved next to each JSON.

| Contract | Ledger | Scanned at (UTC) | Entries | Live | Archived | Expired | Missing | TTL unknown | Files |
|---|---|---|---|---|---|---|---|---|---|
| extend-big | 6179357 | 2026-12-10 16:34 | 602 | 602 | 0 | 0 | 0 | 0 | [JSON](scan/extend-big-testnet.json), [table](scan/extend-big-testnet.txt) |
| check-soon | 6179358 | 2026-12-10 16:34 | 42 | 42 | 0 | 0 | 0 | 0 | [JSON](scan/check-soon-testnet.json), [table](scan/check-soon-testnet.txt) |
| CBM57K | 65925835 | 2026-12-10 16:34 | 4 | 4 | 0 | 0 | 0 | 0 | [JSON](scan/cbm57k-mainnet.json), [table](scan/cbm57k-mainnet.txt) |
| CB23WR | 65925838 | 2026-12-10 16:34 | 4,411 | 115 | 4,296 | 0 | 0 | 0 | [JSON](scan/cb23wr-mainnet.json), [table](scan/cb23wr-mainnet.txt) |

What the rows show:

- **extend-big**: 600 data entries and the instance are all at about 7.0 days left, so they are all near the end of the minimum TTL. The code entry has 60.0 days. This is the starting state for the extend test.
- **check-soon**: the 40 data entries are at 7.0 days. The instance and code are at 60.0 days. This split is on purpose, so the data crosses the thresholds while the instance and code stay live.
- **CBM57K**: all 4 entries are live. The instance and the 2 data entries have 90.7 days, the code has 75.8 days. This is the contract restored on 11 November 2026 (`evidence/mainnet-restore.md`).
- **CB23WR**: 4,296 data entries are archived with TTL 0, each confirmed by a restore simulation, so each row has a note. 114 data entries are live, from 3.9 to 119.9 days. The instance is live with 6.6 days. The plan of 4 November 2026 listed 129 live entries, so 14 fewer are live now, and the contract has not been restored.

## Check results

All runs used the key file of the contract and no signing key.

### check-soon with a webhook

Command, run twice with the same state file:

```
check CBTY5LMGV77MIZXFWPYVJCTXESPHCGP2TG5AB6GHAF3MYHCUKXCX6PLA --network testnet --keys evidence/sprint2/keys/check-soon.keys.json --warn-days 10 --critical-days 3 --state-file <tmp> --webhook-url http://127.0.0.1:<port>/
```

| Run | Ledger | Level | Critical | Warn | OK | Exit code | Webhook POSTs received | Files |
|---|---|---|---|---|---|---|---|---|
| 1 | 6179366 | warn | 0 | 40 | 2 | 2 | 1 | [output](check/check-soon-run1.txt), [exit code](check/check-soon-run1.exit) |
| 2 | 6179366 | warn | 0 | 40 | 2 | 2 | 0 (total still 1) | [output](check/check-soon-run2.txt), [exit code](check/check-soon-run2.exit) |

The 40 data entries are at warn because 7.0 days is at or below 10 days and above 3 days. The instance and the code are ok. Run 1 printed `Alert sent.`

The payload the receiver got is [check/alert-payload-warn.json](check/alert-payload-warn.json). It has `level` `warn`, `previousLevel` `ok`, `cleared` false, the thresholds 10 and 3, and 40 entries, each with the level `warn`.

### The hold

Run 2 crossed the same thresholds with the same 40 keys at the same level. It printed `Alert held: nothing changed since the last alert.` and the receiver got no second POST. The exit code stayed 2, because the hold only stops the alert and does not change the result of the check.

### Mainnet read-only

Command: `check CBM57KNFJGVXBCZWBZZRDAOBZVSCOTSEWWQ4RIIAM2GCX3LHCVMFWCHI --network mainnet --keys evidence/plans/cbm57k-mainnet-keys.json` with the default thresholds of 30 and 7 days, no webhook and no Telegram.

Result at ledger 65925844: level ok, 4 entries, all ok, exit code 0 and the line `No entry crossed a threshold.` Files: [output](check/cbm57k-mainnet.txt), [exit code](check/cbm57k-mainnet.exit).

## Extend on testnet

Run on 10 December 2026 on extend-big. The signer was the testnet deployer account from [testnet-test-contracts.md](testnet-test-contracts.md).

Command: `extend CCUKXV2E63U3LVREZWELPLT5QKBCYFCYOT4OAREFIA4RTJ66UUU7FOPF --network testnet --keys evidence/sprint2/keys/extend-big.keys.json --target-days 30 --max-total-fee 20`. Log: [run 1](extend/extend-big-testnet-run1.txt).

The plan checked 602 entries and skipped 1, the code entry, because it already had about 60 days. It needed 2 transactions of 400 and 201 entries. The footprint entry limit (400) is the limit that binds. Planned fee: 15.4296761 XLM.

| # | Ledger | Result | Entries | Fee charged (XLM) | Hash |
|---|---|---|---|---|---|
| 1 | 6179390 | SUCCESS | 400 | 9.2064237 | [`edbd440540ef3a4163e390994eec767d5fe0aa328da1d765c8b717c7e5b95bba`](https://stellar.expert/explorer/testnet/tx/edbd440540ef3a4163e390994eec767d5fe0aa328da1d765c8b717c7e5b95bba) |
| 2 | 6179391 | SUCCESS | 201 | 4.2105115 | [`86045baf93602a5ccdbbbf851ca6a818e0dcdba9d7803f0dd0743bb804a8fd94`](https://stellar.expert/explorer/testnet/tx/86045baf93602a5ccdbbbf851ca6a818e0dcdba9d7803f0dd0743bb804a8fd94) |

Both hashes were read again with the RPC `getTransaction` call and are `SUCCESS` at those ledgers. Total charged: 13.4169352 XLM, below the plan, because the plan uses the simulated upper estimate.

Rerun right after with the same command: 602 entries already near the target, nothing to extend, no transaction sent. Log: [rerun](extend/extend-big-testnet-run2-rerun.txt).

Scan after the run, at ledger 6179394: 602 entries, 602 live, 0 archived. The 601 extended entries are at 30.0 days and the code entry stays at 60.0 days. Files: [JSON](extend/extend-big-scan-after.json), [table](extend/extend-big-scan-after.txt).

## CI run

To be filled after the manual workflow `ttl-check` (`.github/workflows/ttl-check.yml`) runs once.

## Still to run

- The alert, extend and clear cycle on check-soon. Its data entries reach the critical threshold of 3 days from about 14 December 2026, then an alert, an extend and a cleared alert are recorded.
- A Telegram alert screenshot from a real bot and chat.

### Alert, extend and clear cycle on check-soon (15 December 2026)

The 40 data entries of check-soon reached 2.1 days, under the critical threshold of 3 days. One `check`, one `extend` and a second `check` closed the cycle on testnet.

| Step | Ledger | Result | Evidence |
|---|---|---|---|
| 1. check | 6264019 | critical, 40 entries at 2.1 days, alert sent, exit 3 | [output](check/check-soon-cycle-1-alert.txt), [exit code](check/check-soon-cycle-1-alert.exit) |
| 2. extend, target 30 days | | 1 transaction, 40 entries, fee 0.8883075 XLM, tx `2413736561dcd5a002919022724a4c7acc92e260edc04ac5ff70aa9c25516f66` | [output](extend/check-soon-cycle-2-extend.txt) |
| 3. check | 6264020 | ok, 42 of 42 entries, cleared alert sent, exit 0 | [output](check/check-soon-cycle-3-clear.txt), [exit code](check/check-soon-cycle-3-clear.exit) |

The webhook received two payloads, one critical alert and one cleared alert: [payloads](check/check-soon-cycle-webhook.jsonl).

## Extend on mainnet (16 December 2026)

Two contracts were extended to a target of 87 days, about 13 March 2027 UTC. The signer was a mainnet fee account that only pays fees for TTL Radar: `GDSCLJB35IY3H4UINQWMR4TGDO4ZDEIZZKSDXTG4S3PEPITFU2R2DCCG`. A dry run with `--dry-run --source` ran right before each send, and its fee matched the earlier plan to within 1%.

- **Tansu** `CDXINK2T3P46M4LWK35FVIXXHJ2XHAS4FOVCGVPJ63YV5OVTM24IY5BI`, a live contract of another team. No key file, so only the instance and the code were checked. Command: `extend CDXINK2T3P46M4LWK35FVIXXHJ2XHAS4FOVCGVPJ63YV5OVTM24IY5BI --network mainnet --target-days 87 --max-total-fee 0.2`.
- **CBM57K** `CBM57KNFJGVXBCZWBZZRDAOBZVSCOTSEWWQ4RIIAM2GCX3LHCVMFWCHI`, the token contract restored on 11 November 2026 and now used for tests. Command: `extend CBM57KNFJGVXBCZWBZZRDAOBZVSCOTSEWWQ4RIIAM2GCX3LHCVMFWCHI --network mainnet --keys evidence/plans/cbm57k-mainnet-keys.json --target-days 87 --max-total-fee 6`.

| Contract | Ledger | Result | Entries | Planned fee (XLM) | Fee charged (XLM) | Hash | Log |
|---|---|---|---|---|---|---|---|
| Tansu | 66027704 | SUCCESS | 1 | 0.0472119 | 0.0406526 | [`748bc72ba525ac6b976ed42a4dd42903bc92f959986baf204737010cda16093e`](https://stellar.expert/explorer/public/tx/748bc72ba525ac6b976ed42a4dd42903bc92f959986baf204737010cda16093e) | [output](extend/tansu-mainnet-extend.txt) |
| CBM57K | 66027706 | SUCCESS | 4 | 5.2065502 | 4.5270719 | [`a0447a3eb63da20938a307830b3eadaae9db02a79fdad2987e195b07005040b4`](https://stellar.expert/explorer/public/tx/a0447a3eb63da20938a307830b3eadaae9db02a79fdad2987e195b07005040b4) | [output](extend/cbm57k-mainnet-extend.txt) |

Both hashes were read again from Horizon mainnet: `successful` is true at those ledgers, closed at 14:03:54 and 14:04:04 UTC, and `fee_charged` matches the table. Total charged: 4.5677245 XLM. The fee account had 20.996 XLM before and 16.4282755 XLM after. The output logs mix standard output and standard error, so some lines are cut into each other.

TTL before and after, from `scan`:

| Contract | Entry | Before, ledger 66027679 or 66027680 (days) | After, ledger 66027710 or 66027711 (days) |
|---|---|---|---|
| Tansu | instance | 41.3 | 87.0 |
| Tansu | code | 86.4 | 86.4, skipped, already within 1 day of the target |
| CBM57K | instance | 84.8 | 87.0 |
| CBM57K | 2 data entries | 84.8 | 87.0 |
| CBM57K | code | 69.9 | 87.0 |

Files: Tansu [before](extend/tansu-mainnet-scan-before.txt) and [after](extend/tansu-mainnet-scan-after.txt), CBM57K [before](extend/cbm57k-mainnet-scan-before.txt) and [after](extend/cbm57k-mainnet-scan-after.txt).
