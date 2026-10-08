# Render retirement

**Render is not used. Backend = Hostinger KVM 8** (API + PostgreSQL 16, `infrastructure/kvm/`). The target
architecture is Vercel (web) → Hostinger KVM 8 → Cloudflare R2, Stripe.

Render hosted the legacy API (`umrah-connect-api`, https://umrah-connect-api.onrender.com, service
`srv-d94peplckfvc73adlr9g`). The Render account holds **no database and no data** (checked 2026-10-01 through the
Render API), and nothing in the repository or the production stack depends on it. There is nothing to back up,
migrate or cut over.

| # | State | Status | Owner |
|---|---|---|---|
| 1 | Runtime dependency on Render removed from the repository and the production stack | **DONE** (eng100 A09, 2026-09-19) | engineering |
| 2 | Render account deleted (this also invalidates the API key exposed in git history) | NOT DONE — owner action | repository owner |

## State 1 — runtime dependency removed

Evidence: `evidence/eng100/a09/` —
- `render-inventory-before.txt` / `render-inventory-after.txt`: every mention classified; all runtime and deploy
  surfaces (Dockerfile, compose files, Caddyfile, entrypoint, systemd units, workflows, `start-all.sh`, API source,
  `next.config.mjs`, middleware, every env template) contain no `onrender.com`/`render.com`; no code reads a Render
  variable.
- `container-build-smoke.md`: the API image built and ran as the full KVM stack (Caddy TLS, PostgreSQL 16, migrations
  from empty, sign-in) with a configuration containing no Render value at all; the only `onrender` strings inside the
  image are the guard; Render-era values are refused at boot and by `check-config`.

### Inventory and classification

Command (tracked files, lockfile excluded, PCRE word boundary so the React verb "render" is not counted):
`git grep -P -n -I "onrender|render\.yaml|RENDER_[A-Z]|\bRender\b" -- . ':!pnpm-lock.yaml'`.
Before: 115 hits in 48 files, 19 of them `onrender.com`; no code reads a Render-specific variable (`RENDER_*`, `IS_PULL_REQUEST`).

| Reference | Class | Action |
|---|---|---|
| `render.yaml` (Blueprint: Docker runtime, free plan, `autoDeploy` from `main`, health `/api/v1/health`) | Runtime / deploy dependency | **Deleted.** Its last content stays in history: `git show 9a4da31:render.yaml`. Keeping a copy would only invite a re-import. Deleting the file did not delete the Render service; deleting the account does (state 2). |
| `apps/web/next.config.mjs` `onrender.com` fallback | Runtime dependency (web) | Already removed before this loop: a production build without `API_PROXY_ORIGIN` fails. The remaining comment explains why. |
| API code, `Dockerfile`, `.dockerignore`, `.github/workflows/api-ci.yml`, `start-all.sh`, env templates | Checked | No Render endpoint, variable, build hook or deploy step. The image builds and runs with no Render value (evidence). |
| `platform/api/src/modules/health/health.controller.ts` comment "Render/Koyeb" | Stale comment | Updated. |
| `DEPLOYMENT.md`, `STACK_NOTES.md`, `docs/HANDOFF.md` §3/§6, `.project/workspace.json`, `infrastructure/kvm/README.md`, `INFRASTRUCTURE.md` | Current operational docs | Updated to the KVM target; Render named only as retired/legacy. |
| `docs/migration/01,03,05,06,07,08,09` | Dated migration snapshot (2026-09-12) | Banner "Render is not used. Backend = Hostinger KVM 8" (2026-10-08); Render lines that read as current fact corrected. The pasteable bootstrap prompt (09) is marked superseded. |
| `docs/audit/*`, `IMPLEMENTATION_LOG.md`, `STATUS.md`, `COMPLETION_REPORT.md` | Historical evidence | Kept unchanged, marked RETIRED with a banner. |
| `README.md`, `NEW_MAC_HANDOFF.md`, `docs/control-tower/` BLOCKERS, DECISIONS (D-026), PROVIDER_ACTIVATION_CHECKLIST, CREDENTIAL_REMEDIATION, INFRASTRUCTURE, SECURITY_GATES, FINDINGS_CHECKLIST, ENGINEERING_100_FINAL_REPORT, LOOPS_BACKLOG, AGENT_WORKSPACE_BOOTSTRAP, LOCAL_WORKSPACE_POLICY, the register and both scorecards | Current records | Updated 2026-10-08: Render is not used; the owner deletes the Render account. |
| Other `docs/control-tower/*` loop records and `evidence/` | Historical evidence | Kept unchanged, marked RETIRED with a banner (or a directory note for raw `.txt`/`.json` output). |
| `platform/api/prisma/schema.prisma` comment "Render/Docker" | Stale comment (application code) | Left unchanged (no application-code edits in the 2026-10-08 docs pass). The `debian-openssl-3.0.x` target itself is still required by the Docker image. |
| `apps/web/components/providers/query-provider.tsx` comment (Render cold start) | Historical rationale | Kept: the retry policy is provider-neutral. |
| `docs/ui-ux/*`, `audit/make_report_v2.py` ("Render a …") | False positive (verb) | None. |

### Guards that keep Render out

- The API refuses to start in production when a URL-valued setting points at `*.onrender.com`
  (`platform/api/src/bootstrap/env.validation.ts`, unit-tested), and `infrastructure/kvm/scripts/preflight.sh`
  refuses an `.env.production` that mentions `onrender.com`.
- `scripts/uptime-check.sh` fails a check whose response carries Render's routing headers, so a web proxy still
  pointing at Render is reported as down rather than green.

## State 2 — owner deletes the Render account

The owner deletes the Render account (no dependency, no data). No backup, no cutover and no waiting period are
needed: Render holds no database, the production API goes to the Hostinger KVM 8 (`infrastructure/kvm/README.md`),
and the KVM starts from an empty database.

Deleting the account also invalidates the Render API key that is in pushed git history (`.claude/settings.local.json`,
INT-002 / BLK-09), which is what closes mandatory gate G1. Verification (prints only a status code; expects `401`)
is in `CREDENTIAL_REMEDIATION.md`.

Afterwards, `git grep -ni render` returns only historical records, the production guards below, and the uptime
check's Render-header test.
