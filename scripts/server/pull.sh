#!/bin/bash
# Pull the latest main (read-only deploy key, works when the repo is private). If the code changed: re-install the
# units (so unit edits in the repo take effect) and restart the poller so it runs the new code.
set -euo pipefail
cd /home/ubuntu/kd/repo
before=$(git rev-parse HEAD)
git fetch --quiet origin main
git merge --ff-only --quiet origin/main
after=$(git rev-parse HEAD)
if [ "$before" != "$after" ]; then
  echo "code $before -> $after"
  sudo -n bash scripts/server/install.sh --units-only
  sudo -n systemctl restart kd-fleet.service
fi
