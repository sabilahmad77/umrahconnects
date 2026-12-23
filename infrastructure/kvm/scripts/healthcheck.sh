#!/usr/bin/env bash
# Host-side health check (systemd umrah-healthcheck.timer, every minute). Independent of DNS and of any
# external monitor: containers, the API inside its container and the errors it logs, this host's HTTPS
# edge, disk space, and the age of the backup, of its off-site copy and of the last restore check. Raises an alert through scripts/alert.sh after ALERT_AFTER consecutive failed runs,
# repeats it every ALERT_REPEAT_MINUTES while failing, and sends one recovery message.
#   STATE_DIR=/var/lib/umrah-connect   BACKUP_DIR=/var/backups/umrah-connect
#   ALERT_AFTER=2  ALERT_REPEAT_MINUTES=60  DISK_ALERT_PERCENT=85  BACKUP_MAX_AGE_HOURS=26
#   API_ERROR_LIMIT=5   errors the API may log in 5 minutes; one is enough when email, file storage, the
#                       payment provider or the database is failing
#   RESTORE_CHECK_MAX_AGE_DAYS=9
#   HEALTH_EDGE_ADDRESS=127.0.0.1   where this host's HTTPS edge answers for API_DOMAIN ("" skips the edge check)
#   HEALTH_EDGE_PORT=443
#   UPTIME_CACERT                   passed through to the edge check (private CA in rehearsals)
# Exit 0 healthy, 1 unhealthy (the unit then shows as failed).
set -uo pipefail
cd "$(dirname "$0")/.." || exit 1
. scripts/lib.sh

STATE_DIR="${STATE_DIR:-/var/lib/umrah-connect}"
BACKUP_DIR="${BACKUP_DIR:-/var/backups/umrah-connect}"
ALERT_AFTER="${ALERT_AFTER:-2}"
ALERT_REPEAT_MINUTES="${ALERT_REPEAT_MINUTES:-60}"
DISK_ALERT_PERCENT="${DISK_ALERT_PERCENT:-85}"
BACKUP_MAX_AGE_HOURS="${BACKUP_MAX_AGE_HOURS:-26}"
API_ERROR_LIMIT="${API_ERROR_LIMIT:-5}"
RESTORE_CHECK_MAX_AGE_DAYS="${RESTORE_CHECK_MAX_AGE_DAYS:-9}"
EDGE="${HEALTH_EDGE_ADDRESS-127.0.0.1}"
EDGE_PORT="${HEALTH_EDGE_PORT:-443}"
REPO_SCRIPTS="$(cd ../../scripts && pwd -P)"

problems=""
ok() { printf 'ok   %s\n' "$1"; }
bad() {
  printf 'FAIL %s\n' "$1"
  problems="$problems- $1
"
}

# 1. Containers: running, and healthy where a health check exists.
services="uc-postgres uc-api"
case "$(env_get COMPOSE_FILE)" in *bundled-proxy* | *host-proxy*) services="$services uc-caddy" ;; esac
for svc in $services; do
  id="$(compose ps -q "$svc" 2> /dev/null | head -n 1)"
  if [ -z "$id" ]; then
    bad "$svc: no container"
    continue
  fi
  st="$(docker inspect --format '{{.State.Status}} {{if .State.Health}}{{.State.Health.Status}}{{else}}no-healthcheck{{end}}' "$id" 2> /dev/null)"
  case "$st" in
    "running healthy" | "running no-healthcheck") ok "$svc: $st" ;;
    *) bad "$svc: ${st:-unknown}" ;;
  esac
  # A crash that Docker recovers from within seconds is otherwise never seen.
  restarts="$(docker inspect --format '{{.RestartCount}}' "$id" 2> /dev/null)"
  started="$(date -d "$(docker inspect --format '{{.State.StartedAt}}' "$id" 2> /dev/null)" +%s 2> /dev/null || echo 0)"
  if [ "${restarts:-0}" -gt 0 ] && [ $(($(date +%s) - started)) -lt 300 ]; then
    bad "$svc: stopped by itself and was restarted ($restarts time(s))"
  fi
done

# 2. The API itself, from inside its container (no proxy, no DNS).
if compose exec -T uc-api curl -fsS -m 5 http://127.0.0.1:4000/api/v1/health/ready > /dev/null 2>&1; then
  ok "uc-api readiness (in container)"
else
  bad "uc-api readiness (in container) failed"
fi

# What went wrong inside it. Its log holds no personal data (AppLogger), so the lines can go into the alert.
api_errors="$(compose logs --no-color --no-log-prefix --since 5m uc-api 2> /dev/null |
  sed "s/$(printf '\033')\[[0-9;]*m//g" | sed -n 's/^\[Nest\].* ERROR \(\[.*\)/\1/p')"
error_count="$(printf '%s' "$api_errors" | grep -c . || true)"
outages="$(printf '%s\n' "$api_errors" |
  grep -E 'Email is failing|Gave up on an email|File storage is failing|Payment provider call failed|Database unavailable|Webhook .* failed' || true)"
if [ -n "$outages" ] || [ "$error_count" -ge "$API_ERROR_LIMIT" ]; then
  bad "uc-api logged $error_count error(s) in 5 minutes, latest: $(printf '%s\n' "${outages:-$api_errors}" | tail -n 1 | cut -c1-200)"
else
  ok "uc-api errors in 5 minutes: $error_count"
fi

# 3. This host's HTTPS edge (bundled Caddy or the host's own web server) for API_DOMAIN, including the certificate.
DOMAIN="$(env_get API_DOMAIN)"
if [ -n "$EDGE" ] && [ -n "$DOMAIN" ]; then
  if out="$(UPTIME_API_URL="https://$DOMAIN:$EDGE_PORT" UPTIME_WEB_URL="" UPTIME_CONNECT_TO="$EDGE" UPTIME_ATTEMPTS=2 \
    UPTIME_RETRY_DELAY=3 UPTIME_TIMEOUT=10 "$REPO_SCRIPTS/uptime-check.sh" 2>&1)"; then
    ok "HTTPS edge for $DOMAIN via $EDGE"
  else
    bad "HTTPS edge for $DOMAIN via $EDGE: $(printf '%s\n' "$out" | grep '^FAIL' | tr '\n' ';')"
  fi
fi

# 4. Disk space where the database, the images and the backups live.
for dir in "$BACKUP_DIR" "$(docker info --format '{{.DockerRootDir}}' 2> /dev/null)"; do
  [ -n "$dir" ] && [ -e "$dir" ] || continue
  used="$(df -P "$dir" | awk 'NR == 2 { sub("%", "", $5); print $5 }')"
  if [ "${used:-100}" -lt "$DISK_ALERT_PERCENT" ]; then ok "disk $dir ${used}%"; else bad "disk $dir ${used:-?}% used (limit $DISK_ALERT_PERCENT%)"; fi
done

# 5. A local backup newer than BACKUP_MAX_AGE_HOURS (the nightly timer ran and succeeded).
if [ -n "$(find "$BACKUP_DIR/daily" -maxdepth 1 -name '*.dump' -mmin -$((BACKUP_MAX_AGE_HOURS * 60)) 2> /dev/null | head -n 1)" ]; then
  ok "backup newer than ${BACKUP_MAX_AGE_HOURS}h"
else
  bad "no backup newer than ${BACKUP_MAX_AGE_HOURS}h in $BACKUP_DIR/daily"
fi

if [ -n "$(env_get OFFSITE_REMOTE)" ]; then
  if [ -n "$(find "$BACKUP_DIR/.offsite-ok" -mmin -$((BACKUP_MAX_AGE_HOURS * 60)) 2> /dev/null)" ]; then
    ok "off-site copy newer than ${BACKUP_MAX_AGE_HOURS}h"
  else
    bad "no off-site copy of the backup newer than ${BACKUP_MAX_AGE_HOURS}h"
  fi
fi

# 6. The weekly proof that a backup can be restored (umrah-restore-check.timer). Not expected on a new server
# until its first weekly run is overdue.
RESTORE_OK="$BACKUP_DIR/.restore-ok"
if [ -e "$RESTORE_OK" ]; then
  if [ -n "$(find "$RESTORE_OK" -mtime -"$RESTORE_CHECK_MAX_AGE_DAYS" 2> /dev/null)" ]; then
    ok "restore check newer than ${RESTORE_CHECK_MAX_AGE_DAYS} days"
  else
    bad "no successful restore check for ${RESTORE_CHECK_MAX_AGE_DAYS} days"
  fi
elif [ -n "$(find "$BACKUP_DIR/daily" -maxdepth 1 -name '*.dump' -mtime +"$RESTORE_CHECK_MAX_AGE_DAYS" 2> /dev/null | head -n 1)" ]; then
  bad "no restore check has ever passed on this server"
else
  ok "restore check: first weekly run not due yet"
fi

# Alert state: "<consecutive failures> <epoch of last alert> <alerted 0|1>".
mkdir -p "$STATE_DIR"
STATE="$STATE_DIR/healthcheck.state"
fails=0 last=0 alerted=0
if [ -f "$STATE" ]; then read -r fails last alerted < "$STATE" || true; fi
fails="${fails:-0}"
last="${last:-0}"
alerted="${alerted:-0}"
now="$(date +%s)"
if [ -z "$problems" ]; then
  [ "$alerted" = "1" ] && ./scripts/alert.sh "RECOVERED: all health checks pass again"
  echo "0 0 0" > "$STATE"
  exit 0
fi
fails=$((fails + 1))
if [ "$fails" -ge "$ALERT_AFTER" ] && { [ "$alerted" = "0" ] || [ $((now - last)) -ge $((ALERT_REPEAT_MINUTES * 60)) ]; }; then
  ./scripts/alert.sh "DOWN: $fails consecutive failed health checks" "$problems"
  last="$now"
  alerted=1
fi
echo "$fails $last $alerted" > "$STATE"
exit 1
