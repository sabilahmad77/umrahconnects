#!/usr/bin/env bash
# Run the production stack of this checkout once, on this machine, with throwaway secrets, then remove it:
#   build → check-config → database → migrate (owner) → runtime login → start behind the HTTPS proxy →
#   readiness over HTTPS → backup → restore check.
# Needs Docker only: no server, no account, no real secret. Used by .github/workflows/api-ci.yml.
#   API_IMAGE=<image>        use an image that is already built instead of building one
#   REHEARSE_HTTPS_PORT=18443 REHEARSE_HTTP_PORT=18080   local ports of the proxy
# It runs in its own Compose project and a copy of this directory, so a real .env.production, its data and a
# deployed stack on the same machine are never touched.
set -euo pipefail
cd "$(dirname "$0")/.."
KVM="$(pwd -P)"
REPO="$(cd ../.. && pwd -P)"
WORK="$(mktemp -d)"
HTTPS_PORT="${REHEARSE_HTTPS_PORT:-18443}"
HTTP_PORT="${REHEARSE_HTTP_PORT:-18080}"
DOMAIN=api.rehearsal.localhost # Caddy signs *.localhost itself: no certificate is requested from anyone
export COMPOSE_PROJECT_NAME="uc-rehearsal-$$"
# Keep the scripts' relative paths (…/infrastructure/kvm, …/platform/api/prisma/rls) valid inside the copy.
mkdir -p "$WORK/infrastructure" "$WORK/platform/api/prisma"
cp -R "$KVM" "$WORK/infrastructure/kvm"
cp -R "$REPO/platform/api/prisma/rls" "$WORK/platform/api/prisma/rls"
cp -R "$REPO/scripts" "$WORK/scripts"
cd "$WORK/infrastructure/kvm"

secret() { od -An -N32 -tx1 /dev/urandom | tr -d ' \n'; }
fill() { # KEY=value … → .env.production from the template, with these values
  cp "$KVM/.env.production.example" .env.production
  local kv
  for kv in "$@"; do
    grep -v "^${kv%%=*}=" .env.production > .env.next || true
    printf '%s\n' "$kv" >> .env.next
    mv .env.next .env.production
  done
  chmod 600 .env.production
}
fill "API_DOMAIN=$DOMAIN" "ACME_EMAIL=ops@example.com" \
  "CADDY_HTTP_PUBLISH=127.0.0.1:$HTTP_PORT" "CADDY_HTTPS_PUBLISH=127.0.0.1:$HTTPS_PORT" \
  "POSTGRES_PASSWORD=$(secret)" "APP_DB_PASSWORD=$(secret)" "JWT_SECRET=$(secret)" "PROXY_SHARED_SECRET=$(secret)" \
  "PG_SHARED_BUFFERS=128MB" "PG_EFFECTIVE_CACHE_SIZE=512MB" "PAYMENT_PROVIDER=none" \
  "S3_ENDPOINT=https://storage.example.com" "S3_BUCKET=private" "S3_PUBLIC_BUCKET=public" \
  "S3_PUBLIC_BASE_URL=https://media.example.com" "S3_ACCESS_KEY_ID=rehearsal" "S3_SECRET_ACCESS_KEY=rehearsal" \
  "SMTP_HOST=mail.example.com" "SMTP_USER=rehearsal" "SMTP_PASS=rehearsal"
. scripts/lib.sh

cleanup() {
  local rc=$?
  if [ "$rc" != 0 ]; then
    warn "rehearsal failed; last lines of the API log:"
    compose logs --tail 40 uc-api >&2 2>/dev/null || true
  fi
  compose --profile tools down --volumes --remove-orphans > /dev/null 2>&1 || true
  rm -rf "$WORK"
}
trap cleanup EXIT

if [ -z "${API_IMAGE:-}" ]; then
  API_IMAGE="umrah-connect-api:rehearsal"
  log "building $API_IMAGE"
  docker build -t "$API_IMAGE" "$REPO"
fi
export API_IMAGE

log "configuration check"
compose run --rm --no-deps -T uc-api check-config
log "database, migrations and the API's own login"
compose up -d --wait --wait-timeout 120 uc-postgres
compose run --rm -T uc-migrate
apply_runtime_role "$WORK"
ensure_invoice_index
log "starting the API behind the HTTPS proxy"
compose up -d --wait --wait-timeout 180
compose cp uc-caddy:/data/caddy/pki/authorities/local/root.crt ca.crt > /dev/null
ready="$(curl -fsS -m 20 --noproxy '*' --cacert ca.crt --resolve "$DOMAIN:$HTTPS_PORT:127.0.0.1" \
  "https://$DOMAIN:$HTTPS_PORT/api/v1/health/ready")"
case "$ready" in
  *'"status":"ready"'*'"rowLevelSecurity":"enforced"'*) log "ready over HTTPS, row-level security enforced" ;;
  *) die "unexpected readiness answer: $ready" ;;
esac
log "backup and restore check"
export BACKUP_DIR="$WORK/backups"
OFFSITE_REMOTE="" ALLOW_LOCAL_ONLY_BACKUP=1 ./scripts/pg-backup.sh
RESTORE_CHECK_RESERVE_MB=200 ./scripts/restore-check.sh
log "host health check"
STATE_DIR="$WORK/state" HEALTH_EDGE_PORT="$HTTPS_PORT" UPTIME_CACERT="$PWD/ca.crt" UPTIME_TLS_MIN_DAYS=0 DISK_ALERT_PERCENT=101 ./scripts/healthcheck.sh
log "rehearsal passed"
