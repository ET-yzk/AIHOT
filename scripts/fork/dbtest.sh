#!/usr/bin/env bash
# Runs the database suite, or the files named after the options, against a throwaway copy of the
# local database, and prints the red list; --baseline compares that list with an earlier run.
#
#   bash scripts/fork/dbtest.sh                       # every tests/*.test.ts and modules/*/tests/*.test.ts
#   bash scripts/fork/dbtest.sh tests/hot.test.ts     # one file
#   bash scripts/fork/dbtest.sh --concurrency 10      # more files in parallel (one database copy each)
#   bash scripts/fork/dbtest.sh --baseline .data/reds-before.txt   # what this run broke or fixed
#
# DATABASE_URL is read from .env.local inside a subshell. Sourcing that file into the shell would
# also export MODEL_CALLS_ENABLED=false and the collection flags, and turn a few hundred tests red
# for reasons unrelated to the code.
set -uo pipefail
cd "$(dirname "$0")/../.." || exit 2

db=aihot_test
concurrency=6
baseline=
files=()
while [ $# -gt 0 ]; do
  case "$1" in
    --db) db=$2; shift 2 ;;
    --concurrency) concurrency=$2; shift 2 ;;
    --baseline) baseline=$2; shift 2 ;;
    -h|--help) sed -n '2,14p' "$0"; exit 0 ;;
    *) files+=("$1"); shift ;;
  esac
done
[ ${#files[@]} -gt 0 ] || files=("tests/*.test.ts" "modules/*/tests/*.test.ts")

case "$db" in *_test|*_ci) ;; *) echo "database name must end in _test or _ci: $db" >&2; exit 2 ;; esac

url=$( (set -a; . ./.env.local 2>/dev/null; printf '%s' "${DATABASE_URL:-}") )
[ -n "$url" ] || { echo "DATABASE_URL not found in .env.local" >&2; exit 2; }
url=$(printf '%s' "$url" | sed "s#/[^/]*\$#/$db#")

stamp=$(date +%Y%m%d-%H%M%S)
log=".data/dbtest-$stamp.log"
reds=".data/reds-$stamp.txt"
start=$(date +%s)
mkdir -p .data
printf 'start %s\nurl %s\nconcurrency %s\nfiles %s\n' "$(date +%H:%M:%S)" "$url" "$concurrency" "${files[*]}" > "$log"
DATABASE_URL="$url" node --test-global-setup=tests/databases.ts --import ./tests/databases.ts \
  --test --test-concurrency="$concurrency" --test-timeout=120000 --test-force-exit "${files[@]}" >> "$log" 2>&1
status=$?
# --test-force-exit skips the runner's teardown: drop the copies from a fresh process so the next
# run starts clean, and count that time in the run's elapsed.
DATABASE_URL="$url" node --input-type=module -e 'import("./tests/databases.ts").then((m) => m.globalTeardown())' >> "$log" 2>&1
elapsed=$(( $(date +%s) - start ))

grep '^✖ ' "$log" | sed 's/ ([0-9.]*m\?s)$//; s/^✖ //' | grep -v '^failing tests:$' | sort -u > "$reds"
echo "exit=$status elapsed=${elapsed}s"
grep -E '^ℹ (tests|pass|fail|cancelled)' "$log" | tail -4
echo "reds: $(wc -l < "$reds")  $reds"
echo "log:  $log"
if [ -n "$baseline" ] && [ -f "$baseline" ]; then
  echo "--- new vs $baseline ---"; comm -23 "$reds" "$baseline"
  echo "--- fixed vs $baseline ---"; comm -13 "$reds" "$baseline"
fi
exit $status
