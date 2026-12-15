#!/bin/bash
# Deploys the committed repo state to the local WSL systemd stack.
# Run inside WSL from the repo root:  ./scripts/deploy-local.sh
# From Windows:  wsl -d Ubuntu -u zkye -e bash -lc 'cd ~/project/regwatch && ./scripts/deploy-local.sh'
# Remote deployment is unchanged: use scripts/deploy-direct.sh for the server.
set -euo pipefail
APP=/home/zkye/project/regwatch
cd "$APP"

export NVM_DIR="${NVM_DIR:-$HOME/.nvm}"
# shellcheck disable=SC1091
. "$NVM_DIR/nvm.sh"
nvm use default >/dev/null

git pull --ff-only origin dev

# An upstream sync can retire or add keys. Refuse to deploy while .env and the code disagree, and while
# this checkout's .env key set differs from the Windows checkout's (values are never read or printed).
if [ -f /mnt/e/project/AIHOT/.env ]; then
  node scripts/env-sync-check.ts --compare /mnt/e/project/AIHOT/.env
else
  node scripts/env-sync-check.ts
fi

npm install --no-audit --no-fund
npm run build -w @aihot/web
node --env-file=.env --env-file=.env.local scripts/migrate.ts

# The units and the nvm wrapper live in the repo; keep the installed copies in sync.
mkdir -p "$HOME/.config/systemd/user"
install -m 644 deploy/systemd-user/regwatch-api.service \
  deploy/systemd-user/regwatch-worker.service \
  deploy/systemd-user/regwatch-relay.service \
  deploy/systemd-user/regwatch.target \
  deploy/systemd-user/regwatch-backup.service \
  deploy/systemd-user/regwatch-backup.timer \
  "$HOME/.config/systemd/user/"
systemctl --user daemon-reload

# The web process merged into the API on 3000; stop the old unit before the API binds the port.
systemctl --user disable --now regwatch-web.service 2>/dev/null || true
rm -f "$HOME/.config/systemd/user/regwatch-web.service"
systemctl --user daemon-reload

systemctl --user restart regwatch-api.service
# The worker has ConditionPathExists=.worker-enabled, so this is a no-op until collection resumes.
systemctl --user restart regwatch-worker.service
systemctl --user restart regwatch-relay.service
systemctl --user start regwatch-backup.timer

systemctl --user --no-pager --full status regwatch.target | head -20
