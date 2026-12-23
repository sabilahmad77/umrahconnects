# Render retirement

Render hosted the first version of the API. It is no longer used: the web runs on Vercel and the API and
PostgreSQL 16 run on the Hostinger KVM (`infrastructure/kvm/README.md`). The Render account held one web service,
no database and no data (checked 2026-10-01), so there is nothing to back up, migrate or cut over.

- **This repository:** no Render file, address or variable is used by the code, the image, the workflows or the
  environment templates.
- **Guards kept on purpose:** the API refuses to start in production with a Render address or database
  (`platform/api/src/bootstrap/env.validation.ts`), `infrastructure/kvm/scripts/preflight.sh` refuses the same in the
  server's settings, and `scripts/uptime-check.sh` reports an answer that came through Render as down.
- **Still open (owner):** the old account and its API key; see `CREDENTIAL_REMEDIATION.md`.

Older reports and dated records that mention Render are history, not instructions.
