# API + PostgreSQL on a Hostinger KVM server

Status: **prepared, not deployed.** Nothing here has run against a real server. The stack was rehearsed in disposable
containers, with a throwaway second product beside it and the memory and processors of the target server
(`scripts/rehearse.sh`, and the evidence under `docs/control-tower/evidence/eng100/`).

The target is the owner's **Hostinger KVM 2** (2 processors, 8 GB memory, 100 GB disk), which already runs another
product: use proxy mode *host* and read "Sharing the host" first.

## Architecture

```
Browser ── https://umrahconnect.io ──► Vercel (Next.js web)
                                        │  /proxy-api/* rewrite (+ X-UC-Proxy-Secret, client-IP header)
                                        ▼
                         https://api.umrahconnect.io  (DNS A record → KVM public IP)
                                        │
            ┌────────────────── KVM (Ubuntu 24.04 LTS) — may host other projects ──────────────────┐
            │ :80/:443  the host's nginx → 127.0.0.1:4180 uc-caddy (host mode)                      │
            │           or uc-caddy itself (bundled) · or a proxy in another container (shared)      │
            │   └─► uc-api  (Node 22, NestJS, uid 10001, read-only root FS)   network uc-edge       │
            │         └─► uc-postgres 16  network uc-backend (internal: no internet, no host port)  │
            │ timers: nightly pg_dump → /var/backups/umrah-connect → R2 (rclone) · health every min  │
            └──────────────────────────────────────────────────────────────────────────────────────┘
Cloudflare R2: private documents bucket + public media bucket (app) · separate bucket for DB backups
Stripe: webhooks → https://api.umrahconnect.io/api/v1/payments/webhook/stripe
Google OAuth: redirect → https://umrahconnect.io/proxy-api/auth/google/callback
```

Database roles (R05, Row-Level Security — `docs/control-tower/RLS.md`): PostgreSQL policies only bind a role that is
not a superuser, has no BYPASSRLS and does not own the tables.

| Role | Used by | Credentials |
|---|---|---|
| `POSTGRES_USER` (owner, superuser of this cluster) | `uc-migrate` (migrations), backups, restores, `runtime-role.sql`, operators' `exec uc-postgres psql` | `POSTGRES_PASSWORD` — reaches `uc-postgres` and the one-off `uc-migrate` only; blanked in `uc-api` |
| `uc_app_runtime` (NOLOGIN group, created by the RLS migration) | holds the table grants | — |
| `APP_DB_USER` (e.g. `uc_app`, LOGIN, member of `uc_app_runtime`) | `uc-api`: the running API and every one-off `run uc-api …` command (`bootstrap-admin`, `sync-rbac`, `cleanup-orphans`, `cleanup-retention`, `cleanup-old-data`, which run in explicit system scope) | `APP_DB_PASSWORD` — the API's `DATABASE_URL` |

`scripts/deploy.sh` creates/updates the login after every migration (`scripts/runtime-role.sh` does the same by hand),
and `/api/v1/health/ready` answers 503 in production if the API's login is ever a superuser, BYPASSRLS, an owner of
application tables or a member of such a role — a deployment like that fails its health check and is rolled back.

Deliberately absent: Kafka, Redis, Kubernetes, a queue. Rate limits are per-process in memory, which is correct for a
single API container; move the throttler storage to Redis before ever running several.

## Files

| File | Purpose |
|---|---|
| `../../Dockerfile` | Two-stage image; runs as uid 10001 with root-owned (read-only) code; `tini`; health check; `UC_RELEASE` build arg. Never changes the schema on start. |
| `api-entrypoint.sh` | `serve` (default) · `migrate` · `status` · `check-config` · `bootstrap-admin` · `sync-rbac` · `cleanup-orphans` · `cleanup-retention` · `cleanup-old-data` |
| `docker-compose.yml` | `uc-postgres` + `uc-api` (runtime login) + one-off `uc-migrate` (owner, profile `tools`); no host port at all |
| `docker-compose.bundled-proxy.yml` | `uc-caddy` (non-root, publishes 80/443) + a one-shot volume-ownership step |
| `docker-compose.host-proxy.yml` | `uc-caddy` on `127.0.0.1` only, behind an nginx that is installed on the host |
| `nginx/umrah-connect-api.conf` | the site for that nginx: how to add and remove it is in its first lines |
| `docker-compose.shared-proxy.yml` | joins `uc-api` to an existing reverse proxy's network; publishes nothing |
| `Caddyfile` | TLS, HSTS, 20 MB body limit, hides `/api/docs`, JSON access logs, upstream health checks |
| `.env.production.example` | every production variable by name, including the proxy mode, `OFFSITE_REMOTE` and alerting |
| `scripts/host-setup.sh` | root, idempotent: backup and state directories for the deploy user, env-file mode, systemd units |
| `scripts/set-keys.sh` | asks for each outside service's keys, checks their form and stores them in `.env.production` and `rclone.conf`; makes the server's own passwords |
| `scripts/preflight.sh` | read-only gate before every deployment |
| `scripts/deploy.sh` | preflight → build → config check → backup → migrate (owner) → runtime login → start → health → tag, or roll back |
| `scripts/rollback.sh` | put the API back on an earlier release that is still on the host; never touches the database |
| `scripts/rehearse.sh` | run this whole stack once on any machine with Docker, with throwaway secrets, then remove it — also run by `api-ci` |
| `scripts/runtime-role.sh` | create/update the API's database login and re-apply its grants (`platform/api/prisma/rls/runtime-role.sql`) — after a manual restore |
| `scripts/pg-backup.sh` · `check-offsite.sh` · `pg-restore.sh` | backups with integrity check and off-site copy · off-site reachability · restore drill / replace |
| `scripts/healthcheck.sh` · `alert.sh` | host health check with alert transitions · notification hook |
| `scripts/orphan-cleanup.sh` | O04 orphaned stored-object cleanup (report or apply) |
| `scripts/retention-cleanup.sh` | personal data past its keeping period (report or apply; every period off by default) |
| `scripts/old-data-cleanup.sh` | once, after an upgrade from an older version: cleans old pictures, documents and audit rows (report, or `--apply`) |
| `scripts/firewall.sh` | ufw check, then (opt-in) SSH/80/443 rules |
| `scripts/validate-blueprint.sh` | static validation (compose in every mode, ports, Caddyfile, shell, units) — also run by `infra-ci` |
| `systemd/` | `umrah-backup` (02:30 UTC), `umrah-orphan-cleanup` (03:30 UTC), `umrah-retention-cleanup` (04:00 UTC), `umrah-restore-check` (Sunday 04:30 UTC), `umrah-healthcheck` (every minute), `umrah-alert@` |

## Sharing the host with other projects

- **Names.** Compose project `umrah-connect`: containers `umrah-connect-uc-<service>-1`, volumes
  `umrah-connect_pgdata|uploads|caddy_data|caddy_config`, networks `umrah-connect_uc-backend|uc-edge`. Services are
  called `uc-postgres`, `uc-api`, `uc-caddy` because a service name is also a DNS name on every network it joins;
  the upstream every proxy uses is the alias `umrah-connect-api`.
- **Ports.** PostgreSQL and the API are never published. Only the bundled proxy publishes 80/443, and in host
  mode one port on `127.0.0.1` (`HOST_PROXY_PORT`, 4180); `preflight.sh` enforces this. For database access use `docker compose --env-file .env.production exec uc-postgres psql -U umrah umrah_connects`.
- **Proxy mode** (`COMPOSE_FILE` in `.env.production`):
  - *bundled* — the host has no other web server: this stack's Caddy owns :80/:443 and obtains certificates.
  - *host* — an nginx installed on the host serves another product: set
    `COMPOSE_FILE=docker-compose.yml:docker-compose.host-proxy.yml` and add `nginx/umrah-connect-api.conf` to that nginx
    (its first lines say how). The other product's files are not changed, and nginx is reloaded, never restarted.
  - *shared* — a reverse proxy that runs in a container already owns :80/:443 for several projects: set
    `COMPOSE_FILE=docker-compose.yml:docker-compose.shared-proxy.yml` and `SHARED_PROXY_NETWORK=<its Docker network>`,
    then add the site block of `Caddyfile` (unchanged: it targets `umrah-connect-api:4000`) to that proxy. A non-Caddy
    proxy needs the equivalent: TLS for `API_DOMAIN`, `X-Forwarded-For`/`X-Forwarded-Proto`, a 20 MB body limit,
    60 s timeouts, HSTS, `/api/docs*` → 404.
- **Resources.** PostgreSQL's memory settings default to a 32 GB host. On a small or shared server use the values under
  "small shared server" in `.env.production.example`: they also cap the memory and processors of each container
  (`PG_MEM_LIMIT`, `PG_CPUS`, `API_MEM_LIMIT`, `API_CPUS`), so a fault here cannot take the other product's memory.
  Together the containers can use at most about 2.6 GB; a deployment adds up to about 1 GB for two minutes while it
  builds, and `preflight.sh` refuses to start one with less than 2 GB available.
- **Disk.** One release takes about 0.6 GB and five are kept. The build cache grows without limit: look with
  `docker system df`. `docker builder prune` clears it for every project on the host, so agree on it first.
- **Login.** Give this project its own user. It separates files, timers and settings; it is not a security wall, because
  every member of the `docker` group can control the whole host. Real separation needs a separate server.
- **Backups.** This stack backs up its own database only. The other product's backups are not touched or replaced.
- **Leave alone.** Never restart, upgrade or reconfigure Docker, nginx or the system for this project's sake: all of these
  reach the other product.
- **When to move to an own server.** Any of: available memory stays under 1.5 GB in daily use; the processors are over
  70% busy for an hour; the disk passes 75%; around 40 people use the platform at the same moment every day; or the
  other product slows down during a deployment. The move is a restore on a new host (§5, "Disaster recovery").

- **Firewall.** `scripts/firewall.sh` only reports until run with `FIREWALL_APPLY=1`, and never changes the defaults of an
  already active ufw. Docker-published ports bypass ufw, which is why this stack publishes nothing but 80/443. On a
  shared host only read the report; do not apply.

## 1. Server preparation (once)

**On a server that already runs another product**, first write down what is there (users, containers, networks, ports,
nginx sites, timers, free memory and disk) and make sure a snapshot or backup from the last day exists. Then:

- The user is `umrah`, not `deploy`; of steps 2 to 4 only Docker and a missing `git` or `rclone` are installed. No
  reboot, no system upgrade, no firewall change.
- On Ubuntu 24.04 installing a package can restart other services by itself. Install with
  `sudo env NEEDRESTART_SUSPEND=1 apt-get install …`, after `apt-get install --simulate` shows only new packages.
- If 4180 is taken, set another `HOST_PROXY_PORT`, also in the nginx site. If the network ranges of Docker clash, stop.
- Run step 7 as `sudo DEPLOY_USER=umrah scripts/host-setup.sh`.
- Add the nginx site only after the first deployment is healthy, then `certbot --nginx -d api.umrahconnect.io`.
- Afterwards compare the other product with the first list: same containers, same start times, same answers.

1. Ubuntu 24.04 LTS. A `deploy` user with SSH key login; `PasswordAuthentication no`, `PermitRootLogin no`.
2. `apt install -y unattended-upgrades fail2ban git rclone` and enable unattended security upgrades.
3. Docker Engine + compose plugin from Docker's apt repository; `usermod -aG docker deploy`.
4. Firewall: `sudo infrastructure/kvm/scripts/firewall.sh` (read the report), then `sudo FIREWALL_APPLY=1 SSH_PORT=22 infrastructure/kvm/scripts/firewall.sh`.
5. `git clone https://github.com/sabilahmad77/umrahconnects.git /opt/umrah-connect` as `deploy` (read-only deploy key).
6. `cd /opt/umrah-connect/infrastructure/kvm && cp .env.production.example .env.production` and fill it in:
   - proxy mode (above); `POSTGRES_PASSWORD`, `APP_DB_PASSWORD` (a different value), `JWT_SECRET`,
     `PROXY_SHARED_SECRET`: `openssl rand -hex 32`; keep `APP_DB_USER=uc_app` unless the name is taken;
     keep `AUTH_REFRESH_TOKEN_IN_BODY=false` so production refresh tokens remain in the secure httpOnly cookie;
   - R2, Stripe, SMTP, Google values from their consoles (§10); `OFFSITE_REMOTE` (§5); `ALERT_WEBHOOK_URL` (§6).
     `scripts/set-keys.sh` asks for all of these and the passwords above, one by one, and never shows a secret.
7. `sudo scripts/host-setup.sh` — creates `/var/backups/umrah-connect{,/daily,/weekly}` (deploy, 0700) and
   `/var/lib/umrah-connect` (deploy, 0750), sets `.env.production` to deploy/0600, installs the systemd units.
   Safe to re-run at any time.
8. Off-site backups: configure the rclone remote (§5), then `scripts/check-offsite.sh` must pass.
9. DNS: `api.umrahconnect.io` → A (and AAAA) to the KVM IP. With Cloudflare, use **DNS only** for the first
   certificate, or keep it proxied with SSL mode *Full (strict)*.

## 2. First deployment

```bash
cd /opt/umrah-connect/infrastructure/kvm
./scripts/preflight.sh
docker compose --env-file .env.production up -d uc-postgres
# Fresh database: there is no legacy data to restore (§3).
./scripts/deploy.sh <reviewed-commit-sha>        # build, check-config, backup, migrate, runtime login, start, health, tag :current
# First administrator. Typed at the prompt, so the password stays out of the shell history and the process list.
read -rp 'Admin e-mail: ' PLATFORM_ADMIN_EMAIL; read -rsp 'Admin password: ' PLATFORM_ADMIN_PASSWORD; echo
export PLATFORM_ADMIN_EMAIL PLATFORM_ADMIN_PASSWORD
docker compose --env-file .env.production run --rm -e PLATFORM_ADMIN_EMAIL -e PLATFORM_ADMIN_PASSWORD uc-api bootstrap-admin
unset PLATFORM_ADMIN_EMAIL PLATFORM_ADMIN_PASSWORD
docker compose --env-file .env.production run --rm uc-api sync-rbac
sudo systemctl enable --now umrah-backup.timer umrah-healthcheck.timer umrah-orphan-cleanup.timer umrah-restore-check.timer
curl -fsS https://api.umrahconnect.io/api/v1/health/ready
```

The API refuses to start with unsafe production configuration (`src/bootstrap/env.validation.ts`, also run by
`api-entrypoint check-config` before every migration): missing secrets, `CORS_ORIGINS=*`, non-https `WEB_URL`, the
sandbox payment provider, local storage without a persistent volume, `MAIL_DRIVER=log`, a partial Google
configuration, `GOOGLE_OIDC_STUB_URL`, any `onrender.com` URL, or a database on `render.com`.

## 3. Legacy data — none (fresh install)

There is no earlier production database, so there is nothing to export, restore or reconcile. The first deployment (§2)
starts from an empty database, and `scripts/deploy.sh` applies every committed migration from the baseline as the owner
(`uc-migrate`), then creates the API's runtime login. If a database of an older version turns up, see §5.

## 4. Routine deployment

```bash
cd /opt/umrah-connect/infrastructure/kvm && ./scripts/deploy.sh <reviewed-commit-sha>
```

Refuses commits that are not on `origin/main` and checkouts with local edits, then continues with the deployed
commit's own copy of the script. Runs `preflight.sh`, builds `umrah-connect-api:<sha12>` with `UC_RELEASE=<sha>`, runs
`check-config` in the new image, starts the database and backs it up (an empty first database needs no backup; a
failed off-site copy is a warning, a failed local backup stops the deploy), migrates (`prisma migrate deploy` in the
one-off `uc-migrate` container, as the owner), creates/updates the API's runtime login and re-applies its grants
(`runtime-role.sql`; the password travels only in the environment of that one `psql`, and the step fails unless the
login is not superuser, not BYPASSRLS and owns nothing), starts the stack with `--wait`, checks readiness (which in
production also fails when the API's login could bypass Row-Level Security), then tags the image `:current` (the old one becomes `:previous`;
five release images are kept; deploying the running commit again leaves `:previous` alone). On a failed health check it
starts the release that was running again and waits until it is healthy. A deploy that stops at any step returns the
checkout to the running release's commit, because the timers run their scripts from it. Rehearsed end to end: `docs/control-tower/evidence/eng100/a09/deploy-rehearsal.md`.

**API first, website second.** A release that changes what sign-up sends would refuse people who still have the old form.
For the terms, set `TERMS_SWITCHOVER_UNTIL` in `.env.production` before the deploy, to a time shortly after the website
goes live (with a zone, at most 72 hours ahead; the settings check of the deploy refuses anything else). Until then the old form
still creates accounts, and those people must accept the terms at first use of the new website or app. It ends by itself,
without a restart. The other order, website first, has no such bridge: the old API refuses the new form.

### Check the money records

Two scripts look at money that older releases may have recorded wrongly. A fresh install (§3) should list nothing. Run
the first one after the first deployment, and after any deployment onto a database that already holds bookings:

```bash
cd /opt/umrah-connect/infrastructure/kvm
owner_psql() { docker compose --env-file .env.production exec -T uc-postgres psql -X -U umrah -d umrah_connects "$@"; }
sql=../../platform/api/prisma/scripts
owner_psql < $sql/check-money-records.sql      # read-only: lists bookings, invoices and payments that do not add up
```

Use the values of `POSTGRES_USER` and `POSTGRES_DB` if they are not the defaults. The last line of the list says how
many rows the second script can correct and how many somebody must decide. To correct the first kind:

```bash
scripts/pg-backup.sh                               # the way back is §9 item 3
owner_psql < $sql/correct-money-records.sql    # shows every change and a code; saves nothing
owner_psql -v apply=<code> < $sql/correct-money-records.sql
```

The last command saves exactly the changes that were shown, or stops if they are no longer the same. It changes only
our own records, never money at the payment provider, and writes the old and new values to the audit log. It briefly
blocks bookings and payments, so run it at a quiet moment. Then run the check again. Rehearsal on a throwaway local
database: `platform/api/prisma/scripts/qa/rehearse-money-records.sh`.

## 5. Backups and restore

**Schedule.** `umrah-backup.timer`, 02:30 UTC: `pg_dump -Fc` → `pg_restore --list` (must contain table data) →
SHA-256 (recorded by file name, so any copy verifies) → 14 daily + 8 weekly (Sunday) copies in
`/var/backups/umrah-connect` → off-site copy with size check. Exit 3 means the local dump exists but the off-site
copy failed; the unit fails either way and `umrah-alert@` raises an alert.

**`OFFSITE_REMOTE` contract** (`.env.production`, required in production):
- Form `<rclone-remote>:<bucket>[/<prefix>]`, e.g. `r2-backups:umrah-connect-db-backups/production`. The scripts
  validate the form; `scripts/check-offsite.sh` proves it end to end (remote exists for the deploy user, write,
  read back, delete under `<destination>/.preflight/`). `preflight.sh` runs both before every deployment.
- Missing in production → every backup run fails loudly (the local dump is still written and kept).
  `ALLOW_LOCAL_ONLY_BACKUP=1` exists only for rehearsals and for the safety copy taken by `pg-restore.sh replace`.
- rclone remote requirements (names only; values live in the deploy user's `~/.config/rclone/rclone.conf`, mode 600):
  `type = s3`, `provider = Cloudflare`, `endpoint = https://<account-id>.r2.cloudflarestorage.com`,
  `access_key_id`, `secret_access_key`, `acl = private`, **`no_check_bucket = true`** (a bucket-scoped token may not
  create or list buckets). Create it with `rclone config` as `deploy`. Create the bucket itself in the Cloudflare
  dashboard: with `no_check_bucket = true`, `rclone mkdir` exits 0 without creating anything.
- Cloudflare side: a dedicated bucket (e.g. `umrah-connect-db-backups`), never the application buckets; an R2 API
  token scoped to that one bucket with *Object Read & Write*; lifecycle rules to expire `daily/` after 35 days and
  `weekly/` after 120 days; optionally an R2 bucket lock (retention) rule against deletion by a compromised host.

**Restore check (weekly, automatic).** `umrah-restore-check.timer`, Sunday 04:30 UTC: `scripts/restore-check.sh`
downloads the newest off-site copy and restores it into a scratch database, as below. It refuses to start when the
disk has no room for a second copy of the database. A failure raises an alert, and so does nine days without a pass.

**The same by hand, for any dump (safe).** `scripts/pg-restore.sh /var/backups/umrah-connect/daily/<file>.dump verify` —
verifies the checksum, lists the archive, restores into a scratch database, prints every table's row count, checks
table count and applied migrations, and always drops the scratch database.

**Disaster recovery on a new host.** (`replace` takes no safety copy of an empty database and leaves starting the API
to the deploy that follows.) Prepare the host (§1), `docker compose … up -d uc-postgres`, download the newest
dump **and** its `.sha256` from `OFFSITE_REMOTE/daily/` (`rclone copy`), `scripts/pg-restore.sh <dump> verify`, then
`scripts/pg-restore.sh <dump> replace`, then `scripts/deploy.sh <sha>`.

**Bring in data from the version before migrations** (commit `f71a6de` and older, which used `prisma db push`). Only if
a database of that version turns up; none is known. Take the dump with
`pg_dump --format=custom --no-owner --no-privileges`, record it with `sha256sum <file> > <file>.sha256`, then on the new
server, before its first deployment:
1. `docker compose --env-file .env.production up -d --wait uc-postgres`, then `scripts/pg-restore.sh <dump> replace`.
2. `scripts/deploy.sh <sha>`. It builds the release, sees that there is no migration history, and stops.
3. Record the starting point as already there:
   `API_IMAGE=umrah-connect-api:<sha12> docker compose --env-file .env.production run --rm uc-migrate ./node_modules/.bin/prisma migrate resolve --applied 20260917000000_baseline`.
4. The same `scripts/deploy.sh <sha>` again. It takes a backup and runs every later migration.
5. If the old server's `uploads` folder still exists, copy it into the API's volume, also when new files go to R2:
   `tar -C <old uploads folder> -c . | docker compose --env-file .env.production run --rm --no-deps -T uc-api tar -x -C uploads --no-same-owner`.
6. `scripts/old-data-cleanup.sh`: read the report, then `scripts/old-data-cleanup.sh --apply`, before the platform opens.
   See "Clean-up after an upgrade from an older version" in §7.

Rehearsed with the live version's own tables and sample data: every row of every table was kept.

**Replace the live database** (data damage): `scripts/pg-restore.sh <dump> replace` asks for the database name, takes
a local safety backup, stops `uc-api`, creates the runtime roles if missing, restores with `--exit-on-error`,
re-applies the API's runtime login and grants (`runtime-role.sql`), restarts `uc-api`. Everything written after the
dump is lost — decide consciously. A failed restore leaves `uc-api` stopped.

**After any other restore** (a `pg_restore` by hand, a restore on another server): run
`scripts/runtime-role.sh`, then `docker compose --env-file .env.production restart uc-api`. It re-creates the login
from `APP_DB_USER`/`APP_DB_PASSWORD` and re-applies the grants the API needs; without it the API cannot read the
restored tables. Never "fix" that by pointing the API at the owner: `/health/ready` refuses to report ready.

## 6. Monitoring (I08)

| Layer | What | Where | Activation (owner, after cutover) |
|---|---|---|---|
| Host | `scripts/healthcheck.sh` every minute: containers healthy, API ready inside its container, errors in the API's log (5 in 5 minutes, or one that says email, file storage, the payment provider or the database is failing), a service that crashed and was restarted, this host's HTTPS edge and certificate (≥ 14 days), disk < 85 %, a backup and its off-site copy newer than 26 h, a restore check newer than 9 days. Alerts after 2 failed runs, repeats hourly, sends one recovery message. | `umrah-healthcheck.timer` | `systemctl enable --now umrah-healthcheck.timer`; set `ALERT_WEBHOOK_URL` |
| Jobs | Failed backup, cleanup or restore check → `umrah-alert@<unit>` | `OnFailure=` | same webhook |
| GitHub | `scripts/uptime-check.sh` every 5 min from GitHub's runners: API ready + live, web home, web → `/proxy-api` → API, both certificates, "not served via Render". Failure → failed run (e-mail) + one `uptime-incident` issue, closed on recovery. | `.github/workflows/uptime.yml` | repository variable `UPTIME_MONITOR=on` |
| External | Provider monitor (any HTTPS/keyword monitor, e.g. UptimeRobot, Better Stack, Pingdom, Healthchecks-style): see below | provider | create the account and checks |

External monitor specification (provider-neutral):
1. `GET https://api.umrahconnect.io/api/v1/health/ready` every 1 min from ≥ 2 regions, 10 s timeout, expect HTTP 200
   and the keyword `"ready"`; alert after 2 consecutive failures.
2. `GET https://umrahconnect.io/proxy-api/health/ready` (the browser's path), same rule.
3. `GET https://umrahconnect.io/` → 200.
4. Certificate expiry alerts for `api.umrahconnect.io`, `umrahconnect.io` (and `www.umrahconnect.io` once it has DNS, AUD-020) at 14 days.
5. Alert contacts: the owner's e-mail + the same chat channel as `ALERT_WEBHOOK_URL`.

The GitHub monitor can pause (GitHub delays schedules and stops them in repositories without activity for 60 days),
so it complements the provider monitor rather than replacing it.

## 7. Scheduled jobs

| Unit | When | Command |
|---|---|---|
| `umrah-backup.timer` | 02:30 UTC daily | `scripts/pg-backup.sh` |
| `umrah-orphan-cleanup.timer` | 03:30 UTC daily | `scripts/orphan-cleanup.sh` → `api-entrypoint cleanup-orphans --allow-production [--apply]` (O04, `platform/api/src/modules/storage/cleanup/`). Start with `ORPHAN_CLEANUP_MODE=report`, read a few reports (`journalctl -u umrah-orphan-cleanup`), then switch to `apply`. |
| `umrah-retention-cleanup.timer` | 04:00 UTC daily | `scripts/retention-cleanup.sh` → `api-entrypoint cleanup-retention --allow-production [--apply]` (`platform/api/src/modules/retention/`). Not enabled at launch: see "Keeping periods" below. |
| `umrah-restore-check.timer` | Sunday 04:30 UTC | `scripts/restore-check.sh` |
| `umrah-healthcheck.timer` | every minute | `scripts/healthcheck.sh` |

Inside the API, while it runs: email that could not be sent is tried again for about ten minutes, and removing a
deleted person's details at the payment provider is tried again every 15 minutes.

### When an outside service is down

| Service | What people see | What recovers by itself |
|---|---|---|
| Email | Sign-up works. Password reset and invitations say email is unavailable. | Waiting verification emails are tried 8 times over about nine hours, waiting password resets 5 times over about eleven minutes, also after a restart. After that the person asks for a new one. |
| File storage | An upload ends within about 20 seconds with "try again"; nothing is saved. | Everything, once storage answers. |
| Stripe | Opening a payment ends within about 25 seconds with "try again"; no payment is recorded. Attempts in the next 30 seconds are refused at once. | Everything; Stripe repeats its webhooks for up to three days. |
| Database | "The service is briefly unavailable", and the proxy takes the API out of rotation. | Connections, within seconds. |
| Google | Google Sign-In returns to the sign-in page with an error; email and password still work. | Everything. |

Emails given up in the last 30 days (no address or link is stored):
`docker compose --env-file .env.production exec uc-postgres psql -U umrah umrah_connects -c "SELECT kind, requested_at, attempts, last_error FROM core.waiting_emails WHERE failed_at IS NOT NULL"`.

Redis is not used. Rate limits are counted in the API's memory: they start again when it restarts, and running a second
API container would double them.

### Keeping periods

Each rule in the "How long personal data is kept" section of `.env.production` is off until it has a number of days.
To turn one on: set it, leave `RETENTION_CLEANUP_MODE=report`, run `scripts/retention-cleanup.sh` and read the list (ids
and numbers only), then set `apply` and `sudo systemctl enable --now umrah-retention-cleanup.timer`. A setting that cannot
be read (for example `3`, below the 30-day minimum) stops the job, and the API refuses to start with it. After changing
`ACCOUNT_DELETION_REMOVES_POSTS`, restart the API.

- Open moderation reports, bookings, visa cases and visa requests keep what they concern, however old. Bookings, invoices
  and payments are never deleted.
- A run deletes at most 1,000 records and continues the next day; for a large backlog run the script again.
- Deletion cannot be undone from the application. Backups still hold deleted data until they expire (14 daily, 8 weekly).
- Change the public pages `/privacy` and `/account/delete` in the same release; they name no periods today.

### Clean-up after an upgrade from an older version

Once, with `scripts/old-data-cleanup.sh`, and only if the database or the uploads came from an older version. Without
`--apply` it changes nothing. It can be stopped and run again at any time; a finished run finds nothing more to do.

| What | What happens |
|---|---|
| Public pictures (avatars, posts, listings), on disk and in the public bucket | Rewritten in place without camera, place, time and comments; the picture and its address stay the same. GIFs are not changed. |
| Visa documents in the old public folder `uploads/visa-documents` | Moved to private storage (the configured driver), and the record follows. |
| Audit rows about visa requests, visa documents and traveler links | Reduced to what new versions write. Rows that are the only copy of a replaced document list are kept and counted. |
| Damaged pictures, missing documents, files no record names | Listed, not changed. |
| Travelers' documents saved as web links, old document lists on visa cases, and travelers with the old form's default values | Counted per organization, not changed: the link may be the only copy, and a default cannot be told from a real answer. Ask the organization to upload or check again. |

- Take a backup first (`scripts/pg-backup.sh`). There is no undo, and backups made before keep the old audit rows.
- With R2, purge the photo domain's cache afterwards (Cloudflare → Caching → Purge Everything): copies made before are
  kept for up to a year. A phone or browser that already showed a picture can keep its own copy.

## 8. Operations

- Logs: `docker compose --env-file .env.production logs -f uc-api` (json-file rotation 5 × 20 MB per service);
  host jobs: `journalctl -u umrah-backup -u umrah-healthcheck -u umrah-orphan-cleanup`. Every response carries
  `X-Request-Id`; the same id appears in error logs.
- Health: `/api/v1/health` (liveness, database state, `release`), `/api/v1/health/ready` (503 when the database is
  unreachable, or — in production — when the API's database login is a superuser, BYPASSRLS, an owner of application
  tables or a member of such a role: code `DATABASE_ROLE_UNSAFE`, the reason is in the API log).
- Rotate the API's database password: set a new `APP_DB_PASSWORD` in `.env.production`, then deploy (or
  `scripts/runtime-role.sh` and `docker compose --env-file .env.production up -d uc-api`).
- Validate the blueprint after editing anything here: `scripts/validate-blueprint.sh`.

## 9. Rollback

1. **Application only**: `scripts/rollback.sh` (the release before the running one) or `scripts/rollback.sh <sha12>` (one
   listed by `docker images umrah-connect-api`). It waits until that release is healthy, and starts the running one
   again if it is not. Run it a second time to return.
2. **Release with migrations**: migrations here are additive (new columns, tables, indexes, enum values), so the
   previous image keeps working against the newer schema and step 1 is normally enough.
3. **Data damage**: `scripts/pg-restore.sh <pre-deploy dump> replace`, then redeploy the previous release. Everything
   written after the dump is lost.
4. **A migration failed** (`P3018`; later deploys stop with `P3009`): the running API was not touched. Find out what the
   migration left behind (a migration without its own `BEGIN`/`COMMIT` normally leaves nothing), then record it as rolled
   back and deploy a commit with the corrected migration:
   `docker compose --env-file .env.production run --rm uc-migrate ./node_modules/.bin/prisma migrate resolve --rolled-back <migration name>`.
5. **More than one live customer invoice for a booking** (the deploy lists the bookings and stops after migrating; the
   running API was not touched): in each organization's Finance screen, void the extra invoices, keeping the one that
   holds the payments. Then run the same deploy again; it adds the missing database rule itself.
6. Never run `prisma migrate reset` or `db push --accept-data-loss` in production.

## 10. External configuration

| Service | Setting |
|---|---|
| Vercel (web) | `API_PROXY_ORIGIN=https://api.umrahconnect.io`; forward `X-UC-Proxy-Secret` (= `PROXY_SHARED_SECRET`) and the client IP header on `/proxy-api/*` (XT-R05). No variable may reference `onrender.com`. |
| Cloudflare R2 | Private bucket for documents (`S3_BUCKET`, no public access); public bucket with a custom domain for media (`S3_PUBLIC_BUCKET`, `S3_PUBLIC_BASE_URL`); an API token scoped to those two buckets. A **separate** bucket and token for database backups (§5). |
| Stripe | Webhook `https://api.umrahconnect.io/api/v1/payments/webhook/stripe` with `payment_intent.succeeded`, `payment_intent.processing`, `payment_intent.payment_failed`, `payment_intent.canceled`, `charge.refunded`, `charge.refund.updated`, `refund.updated`, `refund.failed`, `charge.dispute.created`, `charge.dispute.closed`; test keys first |
| Google Cloud | OAuth client (Web), redirect URI `https://umrahconnect.io/proxy-api/auth/google/callback` (and `http://localhost:3000/proxy-api/auth/google/callback` for development) |
| Resend (email) | `SMTP_HOST=smtp.resend.com`, `SMTP_PORT=465`, `SMTP_SECURE=true`, `SMTP_USER=resend`, `SMTP_PASS=` an API key with sending access only; `MAIL_FROM` on the domain verified in Resend. Its MX and SPF records sit on the name `send`, its DKIM on `resend._domainkey`; add a DMARC record. `scripts/set-keys.sh email` asks for all of it |
| Monitoring | §6 |
