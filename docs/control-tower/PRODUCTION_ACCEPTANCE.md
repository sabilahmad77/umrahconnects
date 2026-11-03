# Production acceptance runbook

Use only after every item in `OWNER_ACTIONS.md` is supplied and an explicit production release authorization exists. Record exact commit/image/build IDs and sanitized evidence for every result.

## Required sequence

1. Protected remote CI: migration deploy and zero-drift diff, typecheck, lint, unit, complete E2E, provider integrations, web/API builds, immutable container build, workflow/KVM validation and dependency audit.
2. Security closure: Render revocation receipt; mobile P1 fixes; former credential rejected; no exposed secrets in bundles/logs; branch protection and secret scanning evidenced.
3. KVM rehearsal: clean-host preflight, backup, additive migration, restricted runtime identity, readiness, TLS, failed-release rollback and scratch restore from off-site copy.
4. Providers: real R2, SMTP/DNS authentication, Google OAuth and Stripe test mode, including negative/failure paths. Live Stripe is a separate explicit gate.
5. Web: promote the exact tested build; verify apex and `www`, proxy health, cookie login/refresh/logout, tenant boundaries, critical booking/payment/storage journeys and error handling.
6. Mobile: signed iOS and Android production builds on physical devices; auth lifecycle, origin pinning, permission/role boundaries, offline/retry behavior and credential storage.
7. Operations: timers, independent uptime, backup freshness and deliberate alert/recovery drill.
8. Manual acceptance: owner signs brand, business journeys, provider charges/refunds, recovery and launch authorization.

## Rollback

Stop promotion on any P0/P1, migration drift, failed backup, tenant leak, money-integrity failure, invalid TLS, broken auth refresh or missing alert path. Roll back the application image/build to the previously recorded digest/SHA. Do not reverse database migrations automatically; use a reviewed forward fix or restore only after impact analysis and owner authorization.

## Certificate rule

`PRODUCTION READY — ALL GATES VERIFIED` may be issued only when all above evidence is current for the exact deployed artifacts. Local tests, a successful build, test providers, previews or historical reports cannot substitute for production acceptance.
