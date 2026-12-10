#!/usr/bin/env bash
# Deploys the two testnet contracts used by the extend and check live tests.
# Usage: scripts/deploy-sprint2-contracts.sh <stellar-cli identity> <log file>
# The identity is a stellar-cli key name. Its secret is never printed.
#
# extend-big: 600 persistent entries, more than the 400 footprint entries one
#   transaction can hold, so an extension to one target needs at least 2 transactions.
# check-soon: 40 small persistent entries left at the minimum TTL (about 7 days on
#   testnet), with only the instance and code extended, so `check` sees entries cross
#   the warn and critical thresholds while the contract itself stays live.
set -euo pipefail
SRC="$1"
LOG="$2"
NET=testnet
WASM=examples/test-contract/target/wasm32v1-none/release/ttl_radar_test_contract.wasm

run() {
  # stellar-cli prints the transaction hash on stderr. Keep only that line.
  "$@" 2> >(grep -Ei 'transaction hash|signing transaction' | sed 's/^/  /' >> "$LOG")
}

echo "## upload $(date -u +%FT%TZ)" >> "$LOG"
HASH=$(run stellar contract upload --wasm "$WASM" --source "$SRC" --network "$NET")
echo "wasm_hash $HASH" >> "$LOG"

fill() {
  local id="$1" start="$2" count="$3" size="$4"
  echo "fill $id start=$start count=$count size=$size" >> "$LOG"
  run stellar contract invoke --id "$id" --source "$SRC" --network "$NET" --send yes -- \
    fill --start "$start" --count "$count" --size "$size" > /dev/null
}

deploy() {
  local name="$1"
  echo "## deploy $name $(date -u +%FT%TZ)" >> "$LOG"
  local id
  id=$(run stellar contract deploy --wasm-hash "$HASH" --source "$SRC" --network "$NET")
  echo "contract $name $id" >> "$LOG"
  echo "$id"
}

ID=$(deploy extend-big)
start=0
for size in 32 64 128 256 512 96 192 384 48 160 320 80; do
  fill "$ID" "$start" 50 "$size"
  start=$((start + 50))
done

ID=$(deploy check-soon)
fill "$ID" 0 40 64
# About 60 days for the instance and the code, so only the data entries run low.
echo "extend check-soon instance and code" >> "$LOG"
run stellar contract extend --id "$ID" --source "$SRC" --network "$NET" --ledgers-to-extend 1036800 > /dev/null
run stellar contract extend --wasm "$WASM" --source "$SRC" --network "$NET" --ledgers-to-extend 1036800 > /dev/null

echo "## done $(date -u +%FT%TZ)" >> "$LOG"
