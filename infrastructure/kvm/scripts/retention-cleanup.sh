#!/usr/bin/env bash
# Scheduled clean-up of personal data whose keeping period has passed (systemd umrah-retention-cleanup.timer,
# daily). Runs `api-entrypoint cleanup-retention` (platform/api/src/modules/retention/) in one-off containers.
# Every period is a setting in .env.production (RETENTION_*_DAYS, ACCOUNT_DELETION_REMOVES_POSTS); while they
# are empty nothing is looked up or deleted.
#   RETENTION_CLEANUP_MODE=report (default)  list what would be deleted, delete nothing
#   RETENTION_CLEANUP_MODE=apply             delete it
# Two steps: the records, with the API's own database login; then the email, IP address and device in old audit
# rows, which only the database owner may change (uc-migrate: owner login, no internet, no other settings).
# A failure in either step becomes the unit's result and raises an alert; the other step still runs.
set -euo pipefail
cd "$(dirname "$0")/.."
. scripts/lib.sh

MODE="${RETENTION_CLEANUP_MODE:-$(env_get RETENTION_CLEANUP_MODE)}"
case "${MODE:-report}" in
  report) set -- --allow-production ;;
  apply) set -- --apply --allow-production ;;
  *) die "RETENTION_CLEANUP_MODE must be report or apply" ;;
esac
log "retention clean-up: ${MODE:-report}"
result=0
compose run --rm --no-deps -T uc-api cleanup-retention "$@" || result=$?

AUDIT_DAYS="$(env_get RETENTION_AUDIT_DETAILS_DAYS)"
if [ -n "$AUDIT_DAYS" ] && [ "$AUDIT_DAYS" != 0 ]; then
  compose run --rm --no-deps -T -e "RETENTION_AUDIT_DETAILS_DAYS=$AUDIT_DAYS" uc-migrate cleanup-retention --audit-details "$@" || result=$?
fi
exit "$result"
