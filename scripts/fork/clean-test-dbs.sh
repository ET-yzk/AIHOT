#!/usr/bin/env bash
# Drops the throwaway databases that earlier test runs left behind. A run with --test-force-exit skips
# the harness teardown, so every file's copy stays; dropping them one by one in the harness is slow on
# Windows (one DROP can stall for minutes), while a pool of short drops is not.
#
#   bash scripts/fork/clean-test-dbs.sh --dry-run   # list what would go
#   bash scripts/fork/clean-test-dbs.sh             # drop them
set -uo pipefail
cd "$(dirname "$0")/../.." || exit 2
dry=0
for arg in "$@"; do
  case "$arg" in
    --dry-run) dry=1 ;;
    -h|--help) sed -n '2,9p' "$0"; exit 0 ;;
    *) echo "unknown option: $arg" >&2; exit 2 ;;
  esac
done
url=$( (set -a; . ./.env.local 2>/dev/null; printf '%s' "${DATABASE_URL:-}") )
[ -n "$url" ] || { echo "DATABASE_URL not found in .env.local" >&2; exit 2; }
URL="$url" DRY="$dry" node "$(dirname "$0")/clean-test-dbs.mjs"
