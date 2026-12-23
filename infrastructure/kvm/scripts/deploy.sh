#!/usr/bin/env bash
# Deploy a reviewed commit of main:
#   preflight → build → configuration check → backup → migrate (owner) → runtime login (R05) → start →
#   health check → tag :current (or put the API container back on :current, the release that was running).
#   scripts/deploy.sh <git-sha>
# Migrations run once, as their own step, after the backup — never on container start. They are additive,
# so the previous image keeps working against the migrated schema (README: Rollback). They run in the one-off
# uc-migrate container as the database owner; the API itself only ever connects as APP_DB_USER, the restricted
# runtime login that platform/api/prisma/rls/runtime-role.sql creates/updates right after the migrations
# (Row-Level Security, docs/control-tower/RLS.md). /health/ready fails if the API's login could bypass RLS.
set -euo pipefail
cd "$(dirname "$0")/.."
. scripts/lib.sh

SHA_ARG="${1:?usage: deploy.sh <git-sha>}"
REPO="$(git rev-parse --show-toplevel)"

if [ "${UC_DEPLOY_CHECKED_OUT:-}" = "" ]; then
  git -C "$REPO" fetch --quiet origin
  SHA="$(git -C "$REPO" rev-parse --verify --quiet "${SHA_ARG}^{commit}")" || die "unknown commit $SHA_ARG"
  git -C "$REPO" merge-base --is-ancestor "$SHA" origin/main || die "$SHA is not on origin/main; only reviewed commits of main are deployed"
  [ -z "$(git -C "$REPO" status --porcelain --untracked-files=no)" ] || die "tracked files in $REPO have local edits; refusing to deploy over them"
  git -C "$REPO" checkout --quiet --detach "$SHA"
  # Continue with the deploy logic of the commit being deployed. Bash keeps executing the file it already
  # opened, so without this a fix to this script would only apply to the deploy after the one shipping it.
  UC_DEPLOY_CHECKED_OUT="$SHA" exec ./scripts/deploy.sh "$SHA"
fi
SHA="$UC_DEPLOY_CHECKED_OUT"
[ "$(git -C "$REPO" rev-parse HEAD)" = "$SHA" ] || die "checkout is not at $SHA"

# :current names the running release until a new one is healthy. The timers and later commands run scripts from
# this checkout, so a deploy that stops at any point must leave it on the running release, not on the failed one.
RUNNING_SHA="$(image_revision umrah-connect-api:current)"
restore_checkout() {
  local rc=$?
  [ "$rc" = 0 ] && return
  if git -C "$REPO" rev-parse --verify --quiet "${RUNNING_SHA:-none}^{commit}" > /dev/null; then
    git -C "$REPO" checkout --quiet --detach "$RUNNING_SHA" && warn "checkout reset to the running release $RUNNING_SHA"
  else
    warn "no earlier release is known; the checkout stays at $SHA"
  fi
}
trap restore_checkout EXIT

./scripts/preflight.sh

TAG="umrah-connect-api:$(printf '%s' "$SHA" | cut -c1-12)"
log "building $TAG"
docker build --build-arg UC_RELEASE="$SHA" -t "$TAG" "$REPO"
API_IMAGE="$TAG" compose run --rm --no-deps uc-api check-config

log "database"
compose up -d --wait --wait-timeout 120 uc-postgres
DB="$(env_get POSTGRES_DB)"
TABLES="$(application_tables)" ||
  die "cannot query database ${DB:-umrah_connects}; nothing was changed"
if [ "$TABLES" = "0" ]; then
  log "database ${DB:-umrah_connects} is empty (first deployment): nothing to back up yet"
else
  has_history="$(compose exec -T uc-postgres psql -X -At -U "$(env_get POSTGRES_USER)" -d "${DB:-umrah_connects}" \
    -c "SELECT to_regclass('public._prisma_migrations') IS NOT NULL")" || die "cannot query database ${DB:-umrah_connects}; nothing was changed"
  [ "$has_history" = "t" ] ||
    die "database ${DB:-umrah_connects} has tables but no migration history: it comes from the version before migrations. Nothing was changed. Follow README: \"Bring in data from the version before migrations\", then run this deploy again"
  log "pre-deploy backup"
  rc=0
  ./scripts/pg-backup.sh || rc=$?
  case "$rc" in
    0) ;;
    3) warn "the pre-deploy backup exists locally but its off-site copy failed; continuing (the alert stays raised)" ;;
    *) die "pre-deploy backup failed; nothing was changed" ;;
  esac
fi

log "migrating (uc-migrate, as the database owner)"
API_IMAGE="$TAG" compose run --rm uc-migrate ||
  die "a migration failed; the running API was not touched. Later deploys stay blocked until it is resolved (README: Rollback, \"A migration failed\")"
log "runtime database login"
apply_runtime_role "$REPO" ||
  die "the runtime database login could not be set up; the running API was not touched (the migrations are applied — README: Rollback)"
ensure_invoice_index ||
  die "the database cannot yet guarantee one live customer invoice per booking; the running API was not touched (README: Rollback, \"More than one live customer invoice\")"

log "starting $TAG"
if API_IMAGE="$TAG" compose up -d --wait --wait-timeout 180 &&
  compose exec -T uc-api curl -fsS -m 5 http://127.0.0.1:4000/api/v1/health/ready > /dev/null; then
  # Deploying the running commit again (a changed setting, a rotated password) keeps :previous as it is:
  # otherwise both tags would name one release and there would be nothing left to roll back to.
  if [ -n "$RUNNING_SHA" ] && [ "$RUNNING_SHA" != "$SHA" ]; then
    docker tag umrah-connect-api:current umrah-connect-api:previous
  fi
  docker tag "$TAG" umrah-connect-api:current
  apply_proxy_config
  # Keep the five newest release images plus :current and :previous (rmi of a tag only untags a shared image).
  docker images umrah-connect-api --format '{{.Tag}}' | grep -E '^[0-9a-f]{12}$' | tail -n +6 |
    while read -r old; do docker rmi "umrah-connect-api:$old" > /dev/null 2>&1 || true; done
  log "deployed $SHA"
  exit 0
fi

warn "health check failed for $TAG"
if docker image inspect umrah-connect-api:current >/dev/null 2>&1; then
  if API_IMAGE=umrah-connect-api:current compose up -d --no-deps --wait --wait-timeout 180 uc-api; then
    warn "put the API container back on the release that was running; it is healthy"
  else
    warn "put the API container back on the release that was running, but it is NOT healthy either — investigate now"
  fi
fi
die "deploy of $SHA failed. Migrations are not reversed automatically — see README: Rollback"
