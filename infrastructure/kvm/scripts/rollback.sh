#!/usr/bin/env bash
# Put the API back on an earlier release that is still on this host. Rebuilds nothing, never touches the database.
#   scripts/rollback.sh              the release before the running one (:previous)
#   scripts/rollback.sh <sha12>      a release image listed by `docker images umrah-connect-api`
# Migrations are additive, so an earlier release keeps working against the newer schema (README: Rollback).
# If the earlier release does not become healthy, the running one is started again and nothing else changes.
set -euo pipefail
cd "$(dirname "$0")/.."
. scripts/lib.sh

REPO="$(git rev-parse --show-toplevel)"
TARGET="umrah-connect-api:${1:-previous}"
TO="$(image_revision "$TARGET")"
FROM="$(image_revision umrah-connect-api:current)"
[ -n "$TO" ] || die "there is no image $TARGET on this host; deploy that commit instead (scripts/deploy.sh <git-sha>)"
[ "$TO" != "$FROM" ] || die "$TARGET is the release that is already running ($TO)"
# Start it under its own release tag: :previous names another release once the tags are swapped below.
RELEASE="umrah-connect-api:$(printf '%s' "$TO" | cut -c1-12)"
docker tag "$TARGET" "$RELEASE"

log "rolling back from ${FROM:-unknown} to $TO"
if API_IMAGE="$RELEASE" compose up -d --no-deps --wait --wait-timeout 180 uc-api &&
  compose exec -T uc-api curl -fsS -m 5 http://127.0.0.1:4000/api/v1/health/ready > /dev/null; then
  docker tag umrah-connect-api:current umrah-connect-api:previous
  docker tag "$RELEASE" umrah-connect-api:current
  # The timers run scripts from this checkout: keep it on the running release.
  if git -C "$REPO" rev-parse --verify --quiet "$TO^{commit}" > /dev/null; then
    git -C "$REPO" checkout --quiet --detach "$TO"
    apply_proxy_config
  else
    warn "commit $TO is not in this checkout; it stays at $(git -C "$REPO" rev-parse --short HEAD)"
  fi
  log "running $TO; ${FROM:-the release that was running} is now :previous (run this script again to return to it)"
  exit 0
fi
warn "$TARGET did not become healthy; starting the release that was running"
API_IMAGE=umrah-connect-api:current compose up -d --no-deps --wait --wait-timeout 180 uc-api ||
  die "the release that was running is NOT healthy either — investigate now"
die "rollback failed; ${FROM:-the release that was running} is running again"
