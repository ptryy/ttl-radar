# Mainnet restore evidence

Run on 11 November 2026 with the CLI from the code in tag `sprint1`, against `https://mainnet.sorobanrpc.com`. Source account: `GCCUUZOS4PRUHZQRE6CMY7EUHC34ZN6YSKUTUEIWHVCPTO4J5GE34N3S`, a new account opened for this run. The hash below was read again from Horizon mainnet after the run.

Contract: `CBM57KNFJGVXBCZWBZZRDAOBZVSCOTSEWWQ4RIIAM2GCX3LHCVMFWCHI`

## Plan right before the run

The StellarExpert API returned HTTP 402 on 11 November 2026, so `--from-explorer` could not be used. The 2 data keys of the 4 November plan (`cbm57k-mainnet-plan.json`, built with `--from-explorer`) were written to a key file, and the plan was built again from that file.

Command: `plan CBM57KNFJGVXBCZWBZZRDAOBZVSCOTSEWWQ4RIIAM2GCX3LHCVMFWCHI --network mainnet --keys evidence/plans/cbm57k-mainnet-keys.json --json cbm57k-plan.json`

Result: 4 entries checked (the instance, the contract code and the 2 data keys), 3 archived, 1 live and skipped, 1 transaction, planned fee 0.1548530 XLM. This matches the 4 November plan. Plan JSON: `evidence/plans/cbm57k-mainnet-plan-prerun.json`. Output: `evidence/plans/cbm57k-mainnet-plan-prerun.log`.

## Restore

Command: `restore cbm57k-plan.json --network mainnet --max-total-fee 0.5 --secret-file <key file>`. Log: `evidence/plans/cbm57k-mainnet-run1.log`. Exit code 0. Result: 1 transaction sent, 3 entries restored, fee charged 0.1345498 XLM.

| # | Ledger | Result | Operation | Max fee (stroops) | Fee charged (stroops) | Hash |
|---|---|---|---|---|---|---|
| 1 | 65419251 | SUCCESS | RestoreFootprintOp | 1548530 | 1345498 | [`bf4b1d02b5a3fe939dfe6bc42e5c45ec435ec9075ed8e2a4616a07002ce60871`](https://stellar.expert/explorer/public/tx/bf4b1d02b5a3fe939dfe6bc42e5c45ec435ec9075ed8e2a4616a07002ce60871) |

Horizon: `successful: true`, 1 operation of type `restore_footprint`, created 2026-11-11T07:31:37Z.

## Plan after the run

The same `plan` command, run 2 ledgers later, reports 4 entries checked, 0 archived, 4 live, and says no restore transaction is needed. Output: `evidence/plans/cbm57k-mainnet-plan-after.log`.
