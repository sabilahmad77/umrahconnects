# KVM deployment status

Status date: 2026-11-04. Classification: **locally blueprint-valid; production activation blocked**.

The package uses PostgreSQL 16, a restricted runtime DB role, a separate migration owner, private backend networking, non-root/read-only API execution, capability dropping, Caddy TLS, pre-deploy backup, additive migrations, readiness checks and previous-image rollback. Backups include archive verification, SHA-256, retention and required off-site copy; restore verification uses a scratch database.

Local checks passed: shell syntax, shellcheck, bundled and shared Compose rendering/policies, DB role split, Caddy configuration validation in a container, and action workflow linting. `systemd-analyze` is unavailable on macOS and remains a target-host gate. Synthetic production preflight reached the host disk gate and correctly refused this Mac at 96% use; that is not KVM acceptance.

Production is blocked because no KVM hostname/IP, SSH authority, proxy-mode choice, production database, API DNS, TLS, R2/rclone, SMTP, Google, Stripe, alert destination or independent monitor was available. No production deployment was attempted.

After owner inputs close, the exact workflow is: protected green candidate -> KVM preflight -> backup -> additive `prisma migrate deploy` -> restricted role application -> exact-SHA API deploy -> readiness/TLS -> web exact-build promotion -> public acceptance -> rollback and scratch-restore drills. Migration rollback is forward-fix/restore, never automatic destructive reversal.
