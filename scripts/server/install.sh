#!/bin/bash
# KD Foods jobs on the Oracle server (jobbot). Safe to run again.
#   first time:   sudo bash scripts/server/install.sh            (needs /home/ubuntu/kd/.env, see docs/autopilot.md)
#   after a pull: sudo bash scripts/server/install.sh --units-only
set -euo pipefail
REPO=/home/ubuntu/kd/repo
ENVF=/home/ubuntu/kd/.env
[ -f "$ENVF" ] || { echo "missing $ENVF"; exit 1; }
chown ubuntu:ubuntu "$ENVF"; chmod 600 "$ENVF"
for u in "$REPO"/scripts/server/units/*; do
  install -m 644 "$u" /etc/systemd/system/
done
systemctl daemon-reload
if [ "${1:-}" != "--units-only" ]; then
  systemctl enable --now kd-fleet.service kd-events.timer kd-watchdog.timer kd-pull.timer
fi
systemctl --no-pager --plain list-units 'kd-*' | head -20
