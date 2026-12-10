# TTL Radar

Find the Soroban state that runs out first, extend it in transactions that fit the network limits, alert before an entry archives, and plan restores that are too large for one transaction.

> **Status: stage 2 is built.** `scan`, `extend` and `check` are built and tested. On testnet, `extend` moved 601 entries to 30 days in 2 transactions and `check` sent a webhook alert and held the repeat (`evidence/sprint2/live-tests.md`). The mainnet extension and the Telegram alert are next. `plan` and `restore` from stage 1 are unchanged (`evidence/testnet-restore.md`, `evidence/mainnet-restore.md`). The package is not on npm yet, so install it from source as shown below.

## Why this exists

Soroban rents storage. Every contract entry has a TTL (time to live), and no extension can go past about 180 days (`max_entry_ttl`). When a persistent or instance entry runs out, the network archives it, and the contract cannot use it until someone pays to restore it.

Restore has a hard size limit. One mainnet transaction can touch at most 200 entries and write at most 132,096 bytes. A contract with more archived state than that cannot be restored in one transaction. Automatic restore does not remove the problem, because the transaction that triggers it has the same limits.

Today the operator works out by hand which keys go into which transaction and what each one costs. TTL Radar does that work: it splits the restore into the fewest transactions that fit, shows the fee of each, and runs them safely.

## Usage

### Install from source

Requires Node 20 or later and pnpm.

```
git clone https://github.com/ptryy/ttl-radar.git
cd ttl-radar
pnpm install
pnpm compile
node packages/cli/lib/index.js --help
```

To get a `ttl-radar` command on your path, run `npm link` inside `packages/cli`. The npm package comes with the v1.0 release.

### Plan

```
ttl-radar plan <CONTRACT_ID> --network mainnet --keys keys.json
```

`plan` reads the contract's entries, finds the archived ones, and prints a restore plan:

- how many transactions the restore needs
- which ledger keys go into each transaction
- the simulated fee of each transaction and the total

Entries that are already live are skipped. Nothing is signed or sent. Add `--json plan.json` to save the plan as a file, and `--show-keys` to list the keys of each transaction in the table.

The network has no way to list a contract's storage keys. `plan` finds the instance and code entries from the contract ID. Data entries come from a key file, or from the StellarExpert API with `--from-explorer`:

```json
{
  "persistent": ["COUNTER", { "xdr": "AAAAB..." }],
  "temporary": ["SESSION"],
  "balances": ["CTOKEN..."]
}
```

- `persistent` and `temporary` hold data keys of the contract. Each item is a symbol, `{ "xdr": "<ScVal>" }` or `{ "ledgerKey": "<LedgerKey>" }`.
- `balances` holds token contract IDs. For each one, `scan` adds the balance key of the scanned contract in that token: the persistent entry with the key `Vec[Symbol("Balance"), Address(<scanned contract>)]`. This is the layout of the Stellar Asset Contract. A token with another layout can be scanned on its own, with its balance keys listed as `persistent` keys.
- `plan` reads only `persistent`. The other two lists are checked but do not change the plan.

### Scan

```
ttl-radar scan <CONTRACT_ID> --network mainnet --keys keys.json
```

`scan` reads the TTL of the contract's entries and lists them by urgency. It signs and sends nothing. The rows are the instance, the contract code, the data keys from the key sources, and the token balance keys of the contract:

```
Contract CCW34AQSWVBWDBH46ZEMJUV34XWRMZSNV7IK5DMH5TAOWTFUJJAGOVYO on testnet, ledger 6179041. Key source: key-file.
Entries: 452. Live: 1. Archived: 451. Expired: 0. Missing: 0. TTL unknown: 0.

State         Kind      Durability  TTL (ledgers)  TTL (days)  Key                    Contract
------------  --------  ----------  -------------  ----------  ---------------------  -----------
archived [1]  data      persistent              0         0.0  AAAAEA...AAAAAwAAAD4=  CCW3...OVYO
archived [1]  data      persistent              0         0.0  AAAAEA...AAAAAwAAAD8=  CCW3...OVYO
...
archived [1]  instance  persistent              0         0.0  AAAAFA==               CCW3...OVYO
live          code      persistent        1036670        60.0  AAAABz...T/p3dLnz5JU6  CCW3...OVYO

[1] RPC returned TTL 0, a restore simulation confirmed the entry is archived

Days are estimated at 5 seconds per ledger. Nothing was signed or sent.
```

Each row has a state:

| State | Meaning |
|---|---|
| `live` | The TTL is not below the latest ledger |
| `archived` | A persistent entry past its TTL. It can be restored with `plan` and `restore` |
| `expired` | A temporary entry past its TTL. It is gone and cannot be restored |
| `missing` | The RPC returned nothing for the key |
| `ttl-unknown` | The entry exists but the RPC gave no usable TTL. A note says why |

Rows are sorted with archived, expired and missing first, then `ttl-unknown`, then live entries by TTL from the lowest. Days are `ledgers x 5 / 86400`. The 5 seconds per ledger is an average, so days are an estimate. The same constant is in the JSON as `ledgerSeconds`.

The RPC can return TTL 0 for a live persistent entry (stellar-rpc issue 990), and since protocol 23 it returns TTL 0 for an archived one too. For persistent keys with TTL 0, `scan` simulates one restore with those keys, in batches within the network limit, and never sends it. Keys the simulation keeps are `archived`. Keys it drops are live, and are shown as `ttl-unknown` because their real TTL is not known. If the simulation fails, the keys are `ttl-unknown` and are never guessed as archived.

Key sources can be combined, and repeated keys are counted once:

- `--keys <file>`: the key file below.
- `--keys-url <url>`: an indexer that serves the same JSON. The address must be https (plain http only for localhost and 127.0.0.1). The answer is capped at 5 MB, the request times out after 10 seconds, redirects are refused, and a data key of another contract is rejected.
- `--from-explorer`: persistent keys from the StellarExpert API.

Add `--json scan.json` to save the result, or `--json -` to print only the JSON on standard output. The format is in [docs/scan-json.md](docs/scan-json.md) and [docs/scan-schema.json](docs/scan-schema.json).

### Restore

```
ttl-radar restore plan.json --max-total-fee 5
```

- Each transaction is simulated again right before it is sent.
- `--max-total-fee` (in XLM) stops the run before the total goes over the limit. The limit applies to each run, so the same command run again gets a new budget. On mainnet it is required, and each sent transaction counts at the most it could cost.
- A mainnet plan also needs `--network mainnet`, so the network is confirmed on the command line. Before the first signature the tool prints the network, contract, source account, transaction count and planned fee.
- A plan file that bids an inclusion fee above 0.1 XLM per transaction is refused unless you pass `--inclusion-fee`.
- If a transaction fails or the run is interrupted, run the same command again. It continues from the first entry that is still archived and never pays twice for an entry that is already live.
- The signing key is read from the `TTL_RADAR_SECRET` environment variable or `--secret-file`. It stays on your machine and is never logged.
- `--unsigned --source <public key> --out unsigned.json` writes each transaction as XDR for an external signer instead of sending it. Each entry has its order, sequence number and expiry time. Sign and submit them in order and wait for each to succeed. They stay valid for an hour unless you set `--tx-timeout <seconds>`.
- Exit code 0 means done, 1 means an error or a failed transaction, and 2 means the run stopped at the fee ceiling. After 1, run the same command again to continue. After 2, run it again with a `--max-total-fee` that covers the transactions left, because each run gets a new budget.

### Check

```
ttl-radar check <CONTRACT_ID> --network mainnet --keys keys.json --warn-days 30 --critical-days 7
```

`check` runs the same read as `scan` and judges each entry against two thresholds. An entry is `critical` when it has `--critical-days` days left or fewer (default 7), or when it is archived, expired or missing. It is `warn` at `--warn-days` or fewer (default 30). An entry whose TTL could not be read is reported as unknown and never counts as crossed. A value equal to a threshold counts as crossed. It takes the same key sources as `scan`, prints the crossed entries and a summary, and signs and sends nothing.

The exit code is made for cron and CI:

| Code | Meaning |
|---|---|
| 0 | Nothing crossed a threshold |
| 1 | The tool failed, or an alert could not be delivered when nothing else would have failed the run |
| 2 | A warn threshold is crossed |
| 3 | A critical threshold is crossed |

`--fail-on critical` makes a warn exit 0. `--json <file>` writes the result, `--json -` prints only the JSON.

Alerts go out with `--webhook-url <url>` (a JSON POST, https only, http for localhost) and `--telegram` (reads `TTL_RADAR_TELEGRAM_BOT_TOKEN` and `TTL_RADAR_TELEGRAM_CHAT_ID`). With `--state-file <file>`, an alert is sent only when the level or the set of crossed keys changed since the last delivered alert, and one `cleared` alert follows when all is well again. Without `--state-file`, every run that crosses a threshold sends an alert. Levels, the payload, the Telegram setup, a cron line and a GitHub Actions example are in [docs/alerts.md](docs/alerts.md).

### Extend

```
ttl-radar extend <CONTRACT_ID> --network mainnet --keys keys.json --target-days 90 --dry-run
```

`extend` raises the TTL of live entries to a target, in the fewest transactions. Give exactly one target:

- `--target-days <d>`: live for `d` days from now.
- `--target-ledgers <n>`: live for `n` ledgers from now.
- `--target-date <YYYY-MM-DD>`: live until midnight UTC at the start of that date.

A day is 86,400 seconds and a ledger is 5 seconds, so the target is an estimate in time and exact in ledgers. The target is counted from the ledger each transaction runs in, so the "new live until" ledger in the table is a lower bound: a transaction that runs later lives its entries a little longer. The target must be above 0 and at most `max_entry_ttl - 1` ledgers, which the tool reads from the network. A longer target is refused, and the message gives the ceiling in ledgers and days.

The entries come from the same key sources as `scan` (`--keys`, `--keys-url`, `--from-explorer`). Each transaction holds one extend operation with the entries in its read only footprint, and is simulated for its fee. A batch the simulation rejects for resources is split in two. Any other simulation error stops the plan with its message. The plan leaves out and counts these entries:

| Skipped | Why |
|---|---|
| already near the target | Live until the target ledger or within `--skip-within` days below it |
| archived | Run `restore` first, then `extend` again |
| expired temporary, missing | Nothing left to extend |
| token balances | They live in another contract |
| TTL 0 not confirmed | The RPC gave TTL 0 and a restore simulation could not tell live from archived |

`--skip-within <days>` is a tolerance. An entry that is already live until the target ledger, or within that many days below it, counts as done and is skipped, both when planning and when each transaction is read again before sending. It must be 0 or more and shorter than the target, and when it is not given it is the smaller of one day and a tenth of the target, or 0 for `--target-date`. Because the target is counted from now, a rerun starts at a later ledger and its target is a little further out. Within the window the entries from the first run are still skipped, so a rerun does not pay twice. After more than the window, they are extended again. `--skip-within 0` turns the tolerance off. `--target-date` is exact: the target ledger is fixed by the date, so a rerun asks for the same ledger and the window defaults to 0. Give `--skip-within` to add one.

With `--dry-run` the tool reads the network, simulates, prints the transactions and signs nothing. No secret is needed. The simulation source is `--source <public key>`, or a fixed account that never signs. The table shows the entries, resource fee, total fee, the new live until ledger and its approximate UTC date for each transaction, then the total fee. Add `--json extend-plan.json` to save the plan. The format is in [docs/extend-json.md](docs/extend-json.md).

Without `--dry-run` the tool sends the transactions, with the same safety rules as `restore`:

- Before each transaction it reads its entries again and drops those that are already past the target or no longer live, then simulates again. A second run continues from the state and never pays twice for an entry that is done.
- `--max-total-fee` (in XLM) stops the run before the fee counted so far plus the maximum fee of the next transaction would pass the limit. On mainnet it is required, and each sent transaction counts at the most it could cost.
- Before the first signature the tool prints the network, contract, source account, transaction count and planned fee.
- The signing key is read from `TTL_RADAR_SECRET` or `--secret-file`, and never printed. `--inclusion-fee` and `--tx-timeout` work as in `restore`.
- Exit code 0 means done, 1 means an error or a failed transaction, and 2 means the run stopped at the fee ceiling.

### Networks

Mainnet and testnet, with public RPC endpoints by default. Point at your own node with `--rpc-url`.

## Network limits

TTL Radar reads these from the network every time it runs. They are network settings and can change in a protocol upgrade. Mainnet values at the time of writing:

| Setting | Value |
|---|---|
| Entries one transaction can read from disk | 200 |
| Entries one transaction can write | 200 |
| Bytes one transaction can write | 132,096 |
| Entries in one transaction's footprint | 400 |
| Maximum TTL for any entry (`max_entry_ttl`) | 3,110,400 ledgers, about 180 days |

## Roadmap

| Stage | Scope | Status |
|---|---|---|
| 1 | `plan` and `restore` on mainnet and testnet, with a tested limit engine | done (tag `sprint1`) |
| 2 | `scan` to list entries by urgency, `extend` with a dry run and a fee ceiling on the same limit engine, `check` with thresholds, alerts by webhook and Telegram, and an exit code for CI | built, live tests in progress |
| 3 | `watch` for many contracts from one configuration file, v1.0 on npm, core library as its own package, stellar-cli plugin (`stellar ttl-radar`) | planned |

Not planned: a hosted service, a web dashboard, or anything that holds your keys.

## Project layout

```
packages/core/   network config reader, limit engine, ledger keys, transaction building
packages/cli/    the ttl-radar command
examples/        sample keys.json and a test contract
```

The core library is kept separate from the CLI so other tools can reuse the limit engine.

## Feedback and contributing

Issues and pull requests are welcome. If a plan looks wrong, open an issue with the contract ID, the network and the key file you used.

## License

Apache-2.0. See [LICENSE](LICENSE).
