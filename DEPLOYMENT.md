# Deployment

Target architecture: **Vercel** (web, auto-deploys from `main`) → **Hostinger KVM 2** (API + PostgreSQL 16 behind
Caddy, Docker Compose) → Cloudflare R2 (objects) and Stripe (payments).

- API runbook: **[infrastructure/kvm/README.md](infrastructure/kvm/README.md)** — server setup, first deployment,
  routine deployment, backups and restore, monitoring, rollback.
- Hosting inventory and the Vercel ↔ API contract: **[docs/control-tower/INFRASTRUCTURE.md](docs/control-tower/INFRASTRUCTURE.md)**.

Rules:
- Deploy only reviewed commits of `main` that pass `.github/workflows/api-ci.yml` (`scripts/deploy.sh` refuses others).
- Migrations are an explicit deploy step, taken after a backup (`scripts/deploy.sh`). The container never changes the schema on start.
- Production configuration is checked before deploying (`scripts/preflight.sh`, `api-entrypoint check-config`) and again
  when the API boots. Unsafe values stop the API from starting.
