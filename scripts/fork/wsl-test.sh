#!/usr/bin/env bash
# Run the checks on the Linux side (WSL): the suite needs pg_dump, symlinks, chmod and openssl,
# and the test database already runs inside WSL. Syncs the working tree, builds, then runs there.
#
#   bash scripts/fork/wsl-test.sh                    # full database suite (typecheck + build first)
#   bash scripts/fork/wsl-test.sh tests/hot.test.ts  # one database test file
#   bash scripts/fork/wsl-test.sh --standalone       # the in-process tests (no database harness)
#   bash scripts/fork/wsl-test.sh --web              # the web app's Playwright tests
#   bash scripts/fork/wsl-test.sh --cmd "npm test"   # anything else
# Entry point and troubleshooting: docs/fork/testing.md.
set -uo pipefail
cd "$(dirname "$0")/../.." || exit 2

mode=db
args=()
while [ $# -gt 0 ]; do
  case "$1" in
    --web) mode=web; shift ;;
    --standalone) mode=standalone; shift ;;
    --cmd) mode=custom; args+=("$2"); shift 2 ;;
    -h|--help) sed -n '2,10p' "$0"; exit 0 ;;
    *) args+=("$1"); shift ;;
  esac
done

bash scripts/fork/wsl-sync.sh || exit $?

case "$mode" in
  db) if [ ${#args[@]} -gt 0 ]; then
        cmd="npm run build -w @aihot/web && bash scripts/fork/dbtest.sh --db aihot_test ${args[*]}"
      else
        cmd="npm run build -w @aihot/web && npm run typecheck && bash scripts/fork/dbtest.sh --db aihot_test"
      fi ;;
  standalone) cmd="set -a; . ./.env.local; set +a; npm run test:standalone" ;;
  web) cmd="npm run build -w @aihot/web && npm run test:web" ;;
  custom) cmd=${args[0]} ;;
esac

wsl -e bash -lc "cd \$HOME/project/AIHOT && export PATH=\$HOME/.local/opt/node/bin:\$PATH && $cmd"
