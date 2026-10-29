#!/usr/bin/env bash
# Checks run before a commit or a snapshot leaves this repository.
# 1. Style: no em dash, en dash or semicolon in Markdown files.
# 2. Secrets: no Stellar secret seed in any tracked file.
# 3. Tests (skip with --no-tests).
set -uo pipefail
cd "$(git rev-parse --show-toplevel)"
fail=0


if git grep -n -I -e "$(printf '\xe2\x80\x94')" -e "$(printf '\xe2\x80\x93')" -- . ':!pnpm-lock.yaml' ':!LICENSE'; then
  echo "gate: em dash or en dash found"; fail=1
fi
if git grep -n -I ';' -- '*.md' | grep -v -E '^[^:]+:[0-9]+:\s*(```|    )' | grep -v 'Public Global Stellar Network ; September 2015' | grep -v 'Test SDF Network ; September 2015'; then
  echo "gate: semicolon in Markdown found"; fail=1
fi

if git grep -n -I -E '\bS[A-Z2-7]{55}\b' -- . ':!pnpm-lock.yaml'; then
  echo "gate: possible secret seed found"; fail=1
fi

if [ "${1:-}" != "--no-tests" ]; then
  pnpm -s check || fail=1
fi

if [ "$fail" -ne 0 ]; then echo "gate: FAILED"; exit 1; fi
echo "gate: passed"
