# Alerts

`ttl-radar check` reads a contract the same way `scan` does, judges every entry against two thresholds, and can send an alert to a webhook or to Telegram. It signs and sends no transaction. This page covers the levels, the exit codes, the repeat-alert hold, the payload, and how to run it from cron or CI.

```
ttl-radar check <CONTRACT_ID> --network mainnet --keys keys.json --warn-days 30 --critical-days 7
```

## Levels

Each entry gets a level from its state and its days left (`ttlDays` in the scan JSON):

| Level | When |
|---|---|
| `critical` | days left is at or below `--critical-days` (default 7), or the state is `archived`, `expired` or `missing` |
| `warn` | days left is at or below `--warn-days` (default 30) |
| `unknown` | the state is `ttl-unknown`. The entry is listed in the summary and never counts as crossed |
| `ok` | anything else |

A value equal to a threshold counts as crossed. `--critical-days` must be lower than `--warn-days`, and both must be above 0.

The level of the contract is the worst level of its entries: critical, then warn, then ok. An `unknown` entry does not raise it. Days are an estimate at 5 seconds per ledger, as in `scan`.

## Exit codes

| Code | Meaning |
|---|---|
| 0 | Nothing crossed a threshold |
| 1 | The tool failed: a bad option, an unreachable RPC, or an alert that could not be delivered when nothing else would have failed the run |
| 2 | At least one entry is at warn and none is critical |
| 3 | At least one entry is critical |

`--fail-on critical` makes a warn exit 0, so a job fails only for critical entries. The default is `--fail-on warn`. If an alert cannot be delivered, the error goes to standard error and the exit code is still 2 or 3 when entries crossed. If the code would have been 0, it becomes 1, so a broken alert channel never looks like a clean run.

## Output

The terminal shows a summary line and a table of the crossed entries: level, state, kind, key in short form, days left and the ledger the entry lives until. `--json <file>` writes the full result (`ttl-radar/check`, version 1) with the summary counts and the crossed entries in the scan entry form plus a `level`. `--json -` prints only the JSON on standard output and moves the table to standard error.

## Repeat-alert hold

A cron job that runs every hour should not send the same alert every hour. With `--state-file <file>` the command remembers what the last delivered alert said: the contract, the network, the level, the crossed keys with their level, and the time. It sends an alert only when one of these changed since then:

- the level of the contract
- the set of crossed keys
- the level of any crossed key

Fewer days left on a key that stays at the same level is not a change. When everything is back to ok, one alert with `cleared: true` goes out, and then nothing until something crosses again.

Without `--state-file`, every run that crosses a threshold sends an alert. A run with nothing crossed sends nothing.

The state file is written after every channel delivered, and it is replaced in one step (a temporary file and a rename). If any delivery fails, the file is left as it was, and the next run tries again. This can send a second copy to a channel that worked, which is better than losing the alert on the channel that did not. A state file that is corrupt, or that belongs to another contract or network, is treated as empty and a warning is printed. `--state-file` has no effect without `--webhook-url` or `--telegram`.

## Webhook

`--webhook-url <url>` sends one POST with `content-type: application/json`. The address must be https. Plain http is accepted only for `localhost`, `127.0.0.1` and `[::1]`, which is how to test a receiver. The request times out after 10 seconds and redirects are refused. The address must not hold a user name or password. A non-2xx answer is reported on standard error with the status code and the first 256 characters of the body, cleaned of control characters. The URL itself is never printed, because many webhook URLs are secrets.

Payload:

| Field | Type | Meaning |
|---|---|---|
| `schema` | string | Always `ttl-radar/alert` |
| `version` | integer | Always 1 |
| `network` | string | `mainnet` or `testnet` |
| `contractId` | string | The checked contract |
| `level` | string | `warn`, `critical`, or `ok` for a cleared alert |
| `previousLevel` | string | The level of the last delivered alert, `ok` when there was none |
| `cleared` | boolean | True when the contract went back to ok |
| `checkedAt` | string | Time of the check, ISO 8601 UTC |
| `latestLedger` | integer | The ledger every TTL was measured against |
| `thresholds` | object | `warnDays` and `criticalDays` |
| `entries` | list | The crossed entries in the scan entry form (see [scan-json.md](scan-json.md)), each with an extra `level`. Empty when `cleared` is true |

## Telegram

`--telegram` sends the alert as plain text through the Bot API. It reads two environment variables, and the run fails with exit 1 before any network call if one is missing:

| Variable | Value |
|---|---|
| `TTL_RADAR_TELEGRAM_BOT_TOKEN` | The bot token, like `123456789:ABC...` |
| `TTL_RADAR_TELEGRAM_CHAT_ID` | The chat to write to: a number (negative for a group) or an `@channel` name |

Setup:

1. In Telegram, open a chat with `@BotFather` and send `/newbot`. Follow the questions. BotFather answers with the token.
2. Open a chat with your new bot and send it any message. For a group, add the bot to the group and write a message there.
3. Open `https://api.telegram.org/bot<token>/getUpdates` in a browser. Replace `<token>` with your token. The answer holds `"chat":{"id":...}`. That number is the chat id.
4. Put both values in the environment of the job. Do not put them in a file in the repository.

The message starts with the level in capitals, the network and the contract in short form. Then come up to 10 lines like `data AAAAEA...AAAAAwAAAD4=: 4.2 days left (until ledger 6190000)`, then `+K more` if there are more. An entry that is archived, expired or missing shows its state in place of the days. A cleared alert is one short message.

The bot token never appears in any output. The tool does not print the request URL, and every error text is cleaned of the token before it is shown.

With both `--webhook-url` and `--telegram`, the alert goes to both.

## Cron

Keep the secrets in a file that only the job's user can read, and load it in the cron line. This runs every six hours and writes to a log:

```
0 */6 * * * . /etc/ttl-radar.env && cd /opt/ttl-radar && node packages/cli/lib/index.js check CCONTRACT... --network mainnet --keys keys.json --telegram --state-file /var/lib/ttl-radar/state.json >> /var/log/ttl-radar.log 2>&1
```

`/etc/ttl-radar.env` holds `export TTL_RADAR_TELEGRAM_BOT_TOKEN=...` and `export TTL_RADAR_TELEGRAM_CHAT_ID=...`. Cron ignores the exit code, so the alert is what tells you. Use the exit code when something else watches the job, for example a monitor that pages on a non-zero status.

## GitHub Actions

A scheduled workflow that fails the job on exit 2 or 3. The state file is kept between runs with the cache, because a runner starts empty. The cache is saved even when the check fails.

```yaml
name: ttl-check
on:
  schedule:
    - cron: "0 */6 * * *"
  workflow_dispatch:

jobs:
  check:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: pnpm/action-setup@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 20
          cache: pnpm
      - name: Get TTL Radar
        run: |
          git clone --depth 1 <repository URL> ttl-radar
          cd ttl-radar
          pnpm install --frozen-lockfile
          pnpm compile
      - uses: actions/cache/restore@v4
        with:
          path: alert-state.json
          key: alert-state-${{ github.run_id }}
          restore-keys: alert-state-
      - name: Check
        env:
          CONTRACT_ID: ${{ vars.CONTRACT_ID }}
          TTL_RADAR_TELEGRAM_BOT_TOKEN: ${{ secrets.TTL_RADAR_TELEGRAM_BOT_TOKEN }}
          TTL_RADAR_TELEGRAM_CHAT_ID: ${{ secrets.TTL_RADAR_TELEGRAM_CHAT_ID }}
        run: |
          code=0
          node ttl-radar/packages/cli/lib/index.js check "$CONTRACT_ID" --network mainnet --keys keys.json --telegram --state-file alert-state.json || code=$?
          if [ "$code" -ge 2 ]
          then
            echo "::error::TTL threshold crossed, exit code $code"
          fi
          exit "$code"
      - uses: actions/cache/save@v4
        if: always()
        with:
          path: alert-state.json
          key: alert-state-${{ github.run_id }}
```

Set `CONTRACT_ID` as a repository variable, or write the contract in the command. A failed job sends the usual GitHub notification to the people watching the repository, on top of the Telegram message. Add `--fail-on critical` if only critical entries should fail the job.
