#!/usr/bin/env bash
# Asks for the keys of the outside services one by one and writes them where they belong, so nobody edits a file or
# pastes a key into a chat. Run as the deploy user, in a terminal:
#   scripts/set-keys.sh                 everything, in order
#   scripts/set-keys.sh email|files|backups|payments|google|alerts|server
#   scripts/set-keys.sh website         shows the three values to paste into Vercel (one of them is a secret)
# Enter keeps what is there. Secrets are not shown while they are typed. An answer that cannot be right is asked for
# again and is not saved. Nothing is sent anywhere, and a running API does not change until the next deploy.
set -euo pipefail
cd "$(dirname "$0")/.."
. scripts/lib.sh

[ -f "$ENV_FILE" ] || die "$ENV_FILE does not exist yet: cp .env.production.example $ENV_FILE"
[ -w "$ENV_FILE" ] || die "$ENV_FILE belongs to somebody else: run this as $(owner_of "$ENV_FILE")"
umask 077

# Replace or add one setting; the value arrives on stdin, never on a command line. Single quotes keep "$" and "#".
env_set() { # <name>
  python3 -c '
import os, re, sys
path, name, value = sys.argv[1], sys.argv[2], sys.stdin.read()
if not re.fullmatch(r"[A-Za-z0-9._~:/@%+=,?&-]*", value):
    value = chr(39) + value + chr(39)
lines, out, done = open(path).read().splitlines(), [], False
for line in lines:
    if line.startswith(name + "="):
        if done: continue
        line, done = name + "=" + value, True
    out.append(line)
if not done: out.append(name + "=" + value)
tmp = path + ".new"
with open(os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600), "w") as f: f.write("\n".join(out) + "\n")
os.replace(tmp, path)
' "$ENV_FILE" "$1"
}

# ask <name> <question> <pattern> <what it looks like> [secret]    leaves the answer in $answer ("" = keep)
ask() {
  local name="$1" now=empty
  case "$(env_get "$name")" in '' | *'<'*'>'*) ;; *) now="already set" ;; esac
  while :; do
    printf '%s [%s]: ' "$2" "$now"
    if [ "${5:-}" = secret ]; then
      IFS= read -rs answer || die "stopped"
      echo
    else
      IFS= read -r answer || die "stopped"
    fi
    # A copied key often brings a space or line end along.
    answer="$(printf '%s' "$answer" | tr -d '\r' | sed -e 's/^[[:space:]]*//' -e 's/[[:space:]]*$//')"
    [ -n "$answer" ] || return 0
    case "$answer" in *"'"*)
      echo "  The sign ' cannot be stored. Choose a password without it."
      continue
      ;;
    esac
    if grep -Eq "$3" <<< "$answer"; then return 0; fi
    echo "  That does not look right. Expected: $4. Nothing was saved."
  done
}
save() { # same arguments as ask
  ask "$@"
  [ -n "$answer" ] || return 0
  printf '%s' "$answer" | env_set "$1"
  echo "  saved"
}

ADDRESS='^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$'
HTTPS='^https://[A-Za-z0-9.-]+\.[A-Za-z]{2,}(:[0-9]+)?(/[^[:space:]]*)?$'
BUCKET='^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$'
R2='^https://[a-f0-9]{32}(\.[a-z]+)?\.r2\.cloudflarestorage\.com$'

server() {
  echo "== Passwords the server makes for itself"
  local name
  for name in POSTGRES_PASSWORD APP_DB_PASSWORD JWT_SECRET PROXY_SHARED_SECRET; do
    if [ -n "$(env_get "$name")" ]; then
      echo "$name: already set, not changed"
    else
      openssl rand -hex 32 | tr -d '\n' | env_set "$name"
      echo "$name: made"
    fi
  done
  save ACME_EMAIL "Your email address, for notices about the security certificate" "$ADDRESS" "an email address"
}
email() {
  echo "== Email (Resend: smtp.resend.com, or a Hostinger mailbox: smtp.hostinger.com)"
  save SMTP_HOST "Mail server name" '^[A-Za-z0-9.-]+\.[A-Za-z]{2,}$' "a name such as smtp.resend.com"
  if [ "$(env_get SMTP_HOST)" = smtp.resend.com ]; then
    # Resend has one fixed user name; the API key is the password.
    printf resend | env_set SMTP_USER
    save SMTP_PASS "Resend API key (not shown)" '^re_[A-Za-z0-9_]{10,}$' "starts with re_" secret
  else
    save SMTP_USER "Full address of the mailbox" "$ADDRESS" "an email address"
    save SMTP_PASS "Password of the mailbox (not shown)" '^.{6,}$' "at least 6 characters" secret
  fi
}
files() {
  echo "== Files (Cloudflare R2)"
  save S3_ENDPOINT "S3 API address" "$R2" "https://<32 letters and digits>.r2.cloudflarestorage.com, without anything after it"
  save S3_BUCKET "Name of the private documents bucket" "$BUCKET" "small letters, digits and -"
  save S3_PUBLIC_BUCKET "Name of the public images bucket" "$BUCKET" "small letters, digits and -"
  [ "$(env_get S3_BUCKET)" != "$(env_get S3_PUBLIC_BUCKET)" ] || [ -z "$(env_get S3_BUCKET)" ] ||
    die "documents and images must be two different buckets, or private documents become public: run this part again"
  save S3_PUBLIC_BASE_URL "Web address of the images bucket" "$HTTPS" "https://media.umrahconnect.io"
  save S3_ACCESS_KEY_ID "Access Key ID" '^[A-Za-z0-9]{16,128}$' "letters and digits"
  save S3_SECRET_ACCESS_KEY "Secret Access Key (not shown)" '^[A-Za-z0-9/+=]{32,128}$' "a long row of letters and digits" secret
}
backups() {
  echo "== Backups (a third R2 bucket with its own key)"
  local bucket endpoint id secret
  ask OFFSITE_REMOTE "Name of the backups bucket" "$BUCKET" "small letters, digits and -"
  bucket="$answer"
  if [ -z "$bucket" ]; then return 0; fi
  case "$bucket" in "$(env_get S3_BUCKET)" | "$(env_get S3_PUBLIC_BUCKET)") die "backups need a bucket of their own" ;; esac
  endpoint="$(env_get S3_ENDPOINT)"
  grep -Eq "$R2" <<< "$endpoint" || die "first run: scripts/set-keys.sh files"
  ask BACKUP_KEY_ID "Access Key ID of the backups key" '^[A-Za-z0-9]{16,128}$' "letters and digits"
  id="$answer"
  ask BACKUP_KEY_SECRET "Secret Access Key of the backups key (not shown)" '^[A-Za-z0-9/+=]{32,128}$' "a long row of letters and digits" secret
  secret="$answer"
  [ -n "$id" ] && [ -n "$secret" ] || die "both parts of the backups key are needed. Nothing was saved"
  printf '%s\n%s\n%s\n' "$endpoint" "$id" "$secret" | python3 -c '
import configparser, os, sys
endpoint, key, secret = sys.stdin.read().split("\n")[:3]
path = os.path.expanduser("~/.config/rclone/rclone.conf")
os.makedirs(os.path.dirname(path), mode=0o700, exist_ok=True)
conf = configparser.RawConfigParser()
conf.read(path)
conf["r2-backups"] = dict(type="s3", provider="Cloudflare", endpoint=endpoint, access_key_id=key,
                          secret_access_key=secret, acl="private", no_check_bucket="true")
with open(os.open(path + ".new", os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600), "w") as f: conf.write(f)
os.replace(path + ".new", path)
'
  printf '%s' "r2-backups:$bucket/production" | env_set OFFSITE_REMOTE
  echo "  saved; now run scripts/check-offsite.sh"
}
payments() {
  echo "== Card payments (Stripe). Type none to start without card payments"
  ask PAYMENT_PROVIDER "stripe or none" '^(stripe|none)$' "stripe or none"
  if [ -n "$answer" ]; then printf '%s' "$answer" | env_set PAYMENT_PROVIDER; fi
  if [ "$(env_get PAYMENT_PROVIDER)" = none ]; then return 0; fi
  save STRIPE_PUBLISHABLE_KEY "Publishable key" '^pk_(test|live)_[A-Za-z0-9]+$' "starts with pk_test_ or pk_live_"
  save STRIPE_SECRET_KEY "Secret key (not shown)" '^(sk|rk)_(test|live)_[A-Za-z0-9]+$' "starts with sk_ or rk_" secret
  save STRIPE_WEBHOOK_SECRET "Webhook signing secret (not shown)" '^whsec_[A-Za-z0-9+/=]+$' "starts with whsec_" secret
  case "$(env_get STRIPE_PUBLISHABLE_KEY | cut -d_ -f2)/$(env_get STRIPE_SECRET_KEY | cut -d_ -f2)" in
    test/live | live/test) warn "one Stripe key is a test key and the other is live: enter both again" ;;
  esac
}
google() {
  echo "== Google sign-in"
  save GOOGLE_CLIENT_ID "Client ID" '^[0-9]+-[a-z0-9]+\.apps\.googleusercontent\.com$' "ends with .apps.googleusercontent.com"
  save GOOGLE_CLIENT_SECRET "Client secret (not shown)" '^[A-Za-z0-9_-]{20,}$' "often starts with GOCSPX-" secret
}
alerts() {
  echo "== Alerts"
  save ALERT_WEBHOOK_URL "Webhook address (not shown)" "$HTTPS" "https://hooks.slack.com/services/..." secret
}
website() {
  echo "== For Vercel: Settings, Environment Variables, Production"
  echo "The second value is a secret: paste it into Vercel only, then clear this screen."
  echo "API_PROXY_ORIGIN     https://$(env_get API_DOMAIN)"
  echo "PROXY_SHARED_SECRET  $(env_get PROXY_SHARED_SECRET)"
  echo "S3_PUBLIC_BASE_URL   $(env_get S3_PUBLIC_BASE_URL)"
}

case "${1:-all}" in
  all) for part in server email files backups payments google alerts; do $part; done ;;
  server | email | files | backups | payments | google | alerts | website) "$1" ;;
  *) die "unknown part: $1 (server, email, files, backups, payments, google, alerts or website)" ;;
esac
if [ "${1:-all}" != website ]; then echo "Done. Check everything with scripts/preflight.sh"; fi
