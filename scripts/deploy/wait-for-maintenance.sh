#!/usr/bin/env bash
# Waits for running OS upgrades before staging work, e.g. a Kerberos update can restart PostgreSQL.
set -euo pipefail
maintenance_wait_seconds="${1:-600}"
[[ "$maintenance_wait_seconds" =~ ^[0-9]{1,4}$ ]] && [ "$maintenance_wait_seconds" -le 1800 ] || exit 2
maintenance_deadline=$((SECONDS + maintenance_wait_seconds))
maintenance_reported=0

while true; do
  # The always-active unattended-upgrades supervisor is not the package-upgrade job.
  # These two apt jobs cover scheduled package-list updates and unattended installations.
  maintenance_states="$(systemctl show apt-daily.service apt-daily-upgrade.service --property=ActiveState --value)"
  maintenance_running=0
  while IFS= read -r maintenance_state; do
    case "$maintenance_state" in active|activating|deactivating|reloading) maintenance_running=1 ;; esac
  done <<< "$maintenance_states"
  [ "$maintenance_running" = 1 ] || break
  if [ "$maintenance_reported" = 0 ]; then
    echo 'Waiting for staging OS maintenance to finish before opening database connections.' >&2
    maintenance_reported=1
  fi
  if [ "$SECONDS" -ge "$maintenance_deadline" ]; then
    echo 'Staging OS maintenance is still running; aborting before build/deploy/tests.' >&2
    exit 1
  fi
  sleep 5
done

# An upgrade may have restarted PostgreSQL; require it to be active before proceeding.
systemctl is-active --quiet postgresql@17-main.service
echo 'Staging OS maintenance is idle and PostgreSQL is active.'
