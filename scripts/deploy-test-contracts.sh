#!/usr/bin/env bash
# Deploys the fill contract to testnet and writes persistent entries.
# Usage: scripts/deploy-test-contracts.sh <stellar-cli identity> <log file>
# The identity is a stellar-cli key name. Its secret is never printed.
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

# Three contracts with 450 small entries of mixed sizes (count bound).
for name in mixed-a mixed-b mixed-c; do
  ID=$(deploy "$name")
  start=0
  for size in 32 64 128 256 512 96 192 384 48; do
    fill "$ID" "$start" 50 "$size"
    start=$((start + 50))
  done
done

# One contract where bytes bind: 80 entries of 2,500 bytes and 370 of 64 bytes.
ID=$(deploy heavy-d)
fill "$ID" 0 40 2500
fill "$ID" 40 40 2500
fill "$ID" 80 185 64
fill "$ID" 265 185 64

echo "## done $(date -u +%FT%TZ)" >> "$LOG"
