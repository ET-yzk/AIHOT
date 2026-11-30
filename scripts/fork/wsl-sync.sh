#!/usr/bin/env bash
# Copy this checkout into the WSL mirror (~/project/AIHOT). Tests inside WSL read the tree, and a
# few read "git ls-files", so the mirror's index is moved to this checkout's HEAD as well; its own
# .git is kept (no clone), node_modules and the web build are left alone. The index is refreshed after
# the copy too, so those tests see the worktree under test rather than the last commit's file list.
#
#   bash scripts/fork/wsl-sync.sh
set -o pipefail
cd "$(dirname "$0")/../.." || exit 2
win=$(cygpath -m "$PWD")
wsl_home=$(wsl -e bash -lc 'printf %s "$HOME"') || exit 2
mirror=$WSL_MIRROR
[ -n "$mirror" ] || mirror=$wsl_home/project/AIHOT
wsl -e bash -lc "src=\$(wslpath -u '$win'); dest='$mirror'
  git -C \"\$dest\" fetch --force \"\$src\" HEAD >/dev/null 2>&1 && git -C \"\$dest\" reset --hard FETCH_HEAD >/dev/null || echo 'warning: mirror git not updated' >&2
  rsync -a --delete --exclude node_modules --exclude .git --exclude .data --exclude apps/web/build \"\$src/\" \"\$dest/\"
  git -C \"\$dest\" add -A >/dev/null 2>&1 || true" || exit $?
echo "synced $win -> wsl:$mirror"
