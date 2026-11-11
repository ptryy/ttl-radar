# Mainnet restore command

This page prepares the restore of one mainnet contract. It was run with Variant 2 on 11 November 2026. The hash and the logs are in `evidence/mainnet-restore.md`. The plan below was built with a read-only `plan` run on 4 November 2026 against `https://mainnet.sorobanrpc.com`. The operator picks the wallet and runs the command.

Target contract: `CBM57KNFJGVXBCZWBZZRDAOBZVSCOTSEWWQ4RIIAM2GCX3LHCVMFWCHI`

Plan JSON: `evidence/plans/cbm57k-mainnet-plan.json` (plan output in `evidence/plans/cbm57k-mainnet-plan.log`)

## What the plan found

2 data keys came from StellarExpert. 4 entries were checked (the instance, the contract code and the 2 data keys). 3 are archived, 1 is live and skipped. The plan needs 1 transaction with 3 entries. The expected fee is 0.1548530 XLM (resource fee 0.1548430 XLM plus the 100 stroop inclusion fee). The fee is read from a simulation at the time of the plan, so it can change a little before the run.

## Set up the tool

The `ttl-radar` command is not on the PATH until you set it up. From a checkout of this repo at the merged commit, run these once. Replace `<CHECKOUT>` with the folder path of the checkout.

```
cd <CHECKOUT> && pnpm install && pnpm compile
mkdir -p ~/ttl-radar-work
alias ttl-radar="node <CHECKOUT>/packages/cli/lib/index.js"
```

The last line defines an alias for the current terminal. The commands below use it as written.

## Before the run

1. Pick a mainnet wallet that holds at least 1 XLM. A restore costs about 0.16 XLM, and the account must also keep its base reserve.
2. Rebuild the plan right before the run, because entries can change state: `ttl-radar plan CBM57KNFJGVXBCZWBZZRDAOBZVSCOTSEWWQ4RIIAM2GCX3LHCVMFWCHI --network mainnet --keys evidence/plans/cbm57k-mainnet-keys.json --json ~/ttl-radar-work/cbm57k-plan.json`. The key file holds the 2 data keys that StellarExpert listed on 4 November. On 11 November the StellarExpert API returned HTTP 402, so `--from-explorer` did not work.
3. Check that the table still shows 1 transaction and a total fee close to 0.155 XLM.

## Variant 1: export unsigned XDR (no key on this machine)

Replace `<SOURCE_PUBLIC_KEY>` with the public key (starts with `G`) of the wallet that will sign.

```
ttl-radar restore ~/ttl-radar-work/cbm57k-plan.json \
  --network mainnet \
  --max-total-fee 0.5 \
  --unsigned \
  --source <SOURCE_PUBLIC_KEY> \
  --out ~/ttl-radar-work/cbm57k-unsigned.json
```

The file holds the unsigned transactions in order. Sign each one with the wallet and submit it, and wait for each to succeed before the next. Each transaction expires after 3600 seconds in this mode (`--tx-timeout` changes that).

## Variant 2: sign and send with a local key file

Replace `<PATH_TO_KEY_FILE>` with the path of a file that holds the signing key of the wallet. Keep that file outside any repo, and never paste the key into a terminal history or a chat.

```
ttl-radar restore ~/ttl-radar-work/cbm57k-plan.json \
  --network mainnet \
  --max-total-fee 0.5 \
  --secret-file <PATH_TO_KEY_FILE>
```

Use a key whose account exists on mainnet. The run loads the source account before it builds any transaction, so a key with no mainnet account stops there with an error and sends nothing.

## Expected fee and ceiling

| Item | Value |
|---|---|
| Transactions | 1 |
| Expected total fee | 0.1548530 XLM |
| `--max-total-fee` | 0.5 XLM, about three times the expected fee, so a fee rise passes and a runaway fee stops the run |

The restore re-simulates each transaction before it sends, and it stops before a send that would push the total past the ceiling. A stop exits with code 2. The ceiling applies to each run, so the same command run again gets a new budget of 0.5 XLM and can spend up to that again. Before you continue, read the fee in the stop message, and run again with a `--max-total-fee` that covers only the transactions left. A second run after success sends 0 transactions.

## After the run

Read the transaction hash on a mainnet explorer. It should show `successful` and one `RestoreFootprintOp`. Then run `plan` again. It should report 0 archived entries and no transactions.
