#!/usr/bin/env bash
# Stable entry point for this fork's full test suite: syncs to WSL and runs there.
# Run from Git Bash on Windows. See docs/fork/testing.md.
set -euo pipefail
cd "$(dirname "$0")"

case "$(uname -s)" in
  MINGW*|MSYS*|CYGWIN*) ;;
  *)
    echo "Run this from Git Bash on Windows: bash test-local.sh" >&2
    echo "Inside WSL, use the mirror at ~/project/AIHOT (see docs/fork/testing.md)." >&2
    exit 2
    ;;
esac

command -v cygpath >/dev/null 2>&1 || { echo "cygpath not found; run from Git Bash, not PowerShell/WSL." >&2; exit 2; }
command -v wsl >/dev/null 2>&1 || { echo "wsl.exe not found; run from Git Bash on Windows." >&2; exit 2; }

exec bash scripts/fork/wsl-test.sh "$@"
