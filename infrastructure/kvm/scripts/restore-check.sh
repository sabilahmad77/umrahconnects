#!/usr/bin/env bash
# Weekly proof that the newest backup can be restored (systemd umrah-restore-check.timer): fetches the newest
# off-site copy (the one that matters when this server is gone), or the local dump when OFFSITE_REMOTE is not
# set, and runs "pg-restore.sh <dump> verify" on it. The live database is only read for its size.
#   BACKUP_DIR=/var/backups/umrah-connect
#   RESTORE_CHECK_RESERVE_MB=5120   disk space that must stay free beside the scratch database
# Exit 0 ok; anything else fails the unit, which raises an alert.
set -euo pipefail
cd "$(dirname "$0")/.."
. scripts/lib.sh

BACKUP_DIR="${BACKUP_DIR:-/var/backups/umrah-connect}"
RESERVE_MB="${RESTORE_CHECK_RESERVE_MB:-5120}"
REMOTE="$(env_get OFFSITE_REMOTE)"
REMOTE="${REMOTE%/}"
DB="$(env_get POSTGRES_DB)"
DB="${DB:-umrah_connects}"
DB_USER="$(env_get POSTGRES_USER)"

# The scratch database needs about as much space as the live one. A full disk would stop the live database.
size_mb="$(compose exec -T uc-postgres psql -X -At -U "${DB_USER:-umrah}" -d "$DB" -c "SELECT pg_database_size(current_database()) / 1048576")"
free_mb="$(compose exec -T uc-postgres df -Pm /var/lib/postgresql/data | awk 'NR == 2 { print $4 }')"
[ "$free_mb" -gt $((size_mb + RESERVE_MB)) ] ||
  die "not enough free disk for a restore check: $free_mb MB free, needs $size_mb MB for the copy and $RESERVE_MB MB in reserve"

umask 077
if [ -n "$REMOTE" ]; then
  name="$(rclone lsf --files-only --include '*.dump' "$REMOTE/daily" | sort | tail -n 1)"
  [ -n "$name" ] || die "no backup in $REMOTE/daily"
  WORK="$(mktemp -d "$BACKUP_DIR/restore-check.XXXXXX")"
  trap 'rm -rf "$WORK"' EXIT
  rclone copyto "$REMOTE/daily/$name" "$WORK/$name"
  rclone copyto "$REMOTE/daily/$name.sha256" "$WORK/$name.sha256"
  dump="$WORK/$name"
  log "checking the off-site copy $name"
else
  dump="$(find "$BACKUP_DIR/daily" -maxdepth 1 -name '*.dump' | sort | tail -n 1)"
  [ -n "$dump" ] || die "no backup in $BACKUP_DIR/daily"
  log "OFFSITE_REMOTE is not set; checking the local dump $(basename "$dump")"
fi
./scripts/pg-restore.sh "$dump" verify | tail -n 1
touch "$BACKUP_DIR/.restore-ok" # healthcheck.sh watches its age
log "restore check passed"
