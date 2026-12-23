# Umrah Connect

Multi-tenant, role-based SaaS + marketplace for the Umrah ecosystem — operators,
hotels, transport companies, visa agencies, finance teams, pilgrims, and a
central Super Admin.

- **Live web:** https://umrahconnect.io (Vercel, auto-deploys from `main`)
- **API hosting target:** Hostinger KVM 2 (Docker Compose + Caddy + PostgreSQL 16) — see **[infrastructure/kvm/README.md](infrastructure/kvm/README.md)**. The deployment package is prepared; a live KVM deployment is not established by this repository.
- **Engineering control tower (security model, decisions, evidence):** **[docs/control-tower/](docs/control-tower/CONTROL_TOWER.md)**
- **Canonical engineering and launch state:**
  **[docs/control-tower/](docs/control-tower/CONTROL_TOWER.md)**. Current closure reports and scorecards in that directory override older historical handoffs.
- **New-machine setup:** **[NEW_MAC_HANDOFF.md](NEW_MAC_HANDOFF.md)**. The historical
  **[docs/HANDOFF.md](docs/HANDOFF.md)** is retained only as a superseded record and must not be used operationally.
- **Setting this up on a new Mac?** See **[docs/migration/](docs/migration/)** —
  architecture, exact runtime versions, deployment state, local setup, database,
  environment variables, and a ready-to-paste bootstrap prompt
  ([09_NEW_MAC_BOOTSTRAP_PROMPT.md](docs/migration/09_NEW_MAC_BOOTSTRAP_PROMPT.md)).

## Repo layout (pnpm + turbo monorepo)

| Path | What |
|---|---|
| `apps/web` | Next.js 16 App Router frontend (TanStack Query, Tailwind) |
| `platform/api` | NestJS 10 API (Prisma 5 + Prisma Migrate, PostgreSQL 13-schema multiSchema, capability RBAC) |
| `infrastructure/kvm` | Production stack for Hostinger KVM 2 (Docker Compose, Caddy, PostgreSQL 16, backups) |
| `apps/mobile` | Expo app (not yet at parity) |
| `audit/` | Playwright/Python verification + seed-proof scripts with evidence |
| `IMPLEMENTATION_LOG.md`, `STATUS.md` | Living evidence log of every verified fix |

## Quick start (fresh machine)

Use **[NEW_MAC_HANDOFF.md](NEW_MAC_HANDOFF.md)** from beginning to end. It creates separate
development and test databases, applies committed migrations with `prisma migrate deploy`, creates the
restricted `uc_app` runtime role, and seeds local-only demo data. Do not substitute `prisma db push`, and
do not run the API as the migration owner or another PostgreSQL superuser.

After the one-time setup:

```bash
pnpm setup:check
pnpm dev:all
```

To try the site by hand with sample data and a test login for every role, use one command instead. It needs only
PostgreSQL running, keeps its own database, and writes the logins to `.review/logins.txt`, which Git ignores:

```bash
pnpm review:start            # http://localhost:3100, emails at http://localhost:3102; Ctrl+C stops it
pnpm review:start --reset    # start again from fresh sample data
```

Local demo credentials in the handoff are development data only. They must never be enabled in production.

## Quality gate

```bash
pnpm --filter @umrah-connects/api typecheck
pnpm --filter @umrah-connects/api lint
pnpm --filter @umrah-connects/api exec vitest run                                   # unit
pnpm --filter @umrah-connects/api exec vitest run --config vitest.e2e.config.ts     # security e2e (uses umrah_connects_test)
pnpm --filter @umrah-connects/web test:browser                                      # main journeys in a real browser
```

`test:browser` starts the API and the website on a throwaway local database, with stand-ins for Stripe, Google and
email. What it covers and needs is described at the top of `apps/web/scripts/browser-tests.mjs`.

## Deploying

Pushing to `main` deploys the web app (Vercel). The API is deployed to Hostinger KVM 2 from reviewed commits with
`infrastructure/kvm/scripts/deploy.sh` (backup → migrate → start → health check). Run the quality gate and
both production builds first:

```bash
pnpm --filter @umrah-connects/web exec next build
pnpm --filter @umrah-connects/api exec nest build
```
