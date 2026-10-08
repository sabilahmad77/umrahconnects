# Deployment

Target architecture: **Vercel** (web, auto-deploys from `main`) → **Hostinger KVM 8** (API + PostgreSQL 16 behind
Caddy, Docker Compose) → Cloudflare R2 (objects) and Stripe (payments).

- API runbook: **[infrastructure/kvm/README.md](infrastructure/kvm/README.md)** — server setup, first deployment,
  routine deployment, backups and restore, monitoring, rollback.
- Hosting inventory and the Vercel ↔ API contract: **[docs/control-tower/INFRASTRUCTURE.md](docs/control-tower/INFRASTRUCTURE.md)**.
- Render retirement: **[docs/control-tower/RENDER_RETIREMENT.md](docs/control-tower/RENDER_RETIREMENT.md)**.

**Render is not used. Backend = Hostinger KVM 8.** `render.yaml` was removed from the repository, and the owner deletes
the Render account (no dependency, no data).

Rules:
- Deploy only reviewed commits of `main` that pass `.github/workflows/api-ci.yml` (`scripts/deploy.sh` refuses others).
- Migrations are an explicit deploy step, taken after a backup (`scripts/deploy.sh`). The container never changes the schema on start.
- Production configuration is checked before deploying (`scripts/preflight.sh`, `api-entrypoint check-config`) and again
  when the API boots. Unsafe values stop the API from starting.
