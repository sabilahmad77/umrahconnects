#!/usr/bin/env bash
# One-time clean-up of data stored by older versions, for a server whose database and uploads came from one.
# Run it after the upgrade and before the platform opens. Runs `api-entrypoint cleanup-old-data`
# (platform/api/src/modules/legacy-data/) in one-off containers.
#   scripts/old-data-cleanup.sh           report what would change, change nothing
#   scripts/old-data-cleanup.sh --apply   change it
# Two steps: the stored files, with the API's own database login; then the audit rows, which only the database
# owner may change (uc-migrate: owner login, no internet, no storage). Safe to stop and to run again. A failure in
# one step does not stop the other; the script then ends with that step's exit code.
set -euo pipefail
cd "$(dirname "$0")/.."
. scripts/lib.sh

case "$#:${1:-}" in
  0:) MODE=report ;;
  1:--apply) MODE=apply ;;
  *) die "usage: scripts/old-data-cleanup.sh [--apply]" ;;
esac
log "clean-up of old data: $MODE"
result=0
compose run --rm --no-deps -T uc-api cleanup-old-data "$@" --allow-production || result=$?
compose run --rm --no-deps -T uc-migrate cleanup-old-data --audit-rows "$@" --allow-production || result=$?
exit "$result"
