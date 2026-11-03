# Umrah Connect production closure report

Status date: 2026-11-04 (Asia/Qatar)  
Candidate branch: `closure/codex-platform-20261103`  
Starting commit: `8276f8f1b75727b170ccdf8c6321befa5e81f587`  
Classification: **BLOCKED — mobile production authentication/credential P1s and unresolved owner/provider activation**

## 1. Executive summary

The active web/API/KVM engineering baseline was audited, hardened and rerun locally. Confirmed API production-configuration, demo-seed, false-success mutation and webhook crash/replay defects were fixed with regressions. Web and API builds, local stand-in providers, RLS/tenant isolation, adversarial API probes, unit tests and the final API container build have current evidence. Production cannot be certified: the mobile artifact has two open P1s, historical Render credential revocation is unproven, API/KVM/providers are not activated, `www` TLS is invalid, API DNS is absent, remote CI has no candidate run, dependency advisory lookup did not return, and no signed-device/manual production acceptance occurred.

## 2. Branch and repository state

The candidate was created from the newest fetched closure baseline, `origin/finalize/ready-to-go` at `8276f8f`. `origin/main` was 207 commits behind that baseline; older Claude/integration branches were ancestors, so no newer branch was merged. The active monorepo is `apps/web`, `apps/mobile`, `platform/api`, `infrastructure/kvm`, `audit` and control-tower documentation. `plugins/*` is legacy/reference scaffold code, not the registered active runtime.

## 3. Architecture map

Next.js web proxies to a NestJS API; mobile calls the API directly; Nest modules use Prisma/PostgreSQL with capability guards, service ownership checks and forced RLS; production storage is R2/S3-compatible, email is SMTP, Google is OIDC/PKCE, and payments use provider adapters with Stripe webhooks. The KVM package separates migration-owner and restricted runtime DB identities, private backend networks, API container, PostgreSQL, Caddy, backups, restore verification, timers and health checks. Vercel hosts the web. Hostinger KVM is the intended API/database runtime; Render is legacy and must be deleted/revoked.

## 4. Source-of-truth reconciliation

Root setup/release guidance now points to current control-tower reports and `NEW_MAC_HANDOFF.md`. The old `docs/HANDOFF.md` is explicitly historical because it incorrectly prescribed `prisma db push` and claimed no migration directory. Current authority uses committed additive migrations and `prisma migrate deploy`. Historical 155/169 evidence is retained but its G2 PASS is superseded by current mobile P1 findings.

## 5. API and auth closure

Production startup now fails closed unless refresh tokens stay out of JSON, throttling is enabled, SMTP is configured, provider modes are valid, object-storage configuration is complete/HTTPS and Stripe includes a publishable key. Group-member, booking-pilgrim and driver-assignment removals now return 404 when nothing changes. The global API remains deny-by-default with server-reloaded capabilities/session state, strict validation and stable masked errors.

## 6. Database, RLS and migrations

The new webhook lease migration is additive and was applied by the E2E fresh-reset path. The complete local RLS suite passed 138/138 using its restricted runtime role and explicitly proved cross-tenant read/write denial, WITH CHECK enforcement and protected-table classification. Current production database state and drift remain unknown because no production database exists/was accessible. Local PostgreSQL is 15.19 while the target is PostgreSQL 16, so target-host migration/restore acceptance remains mandatory.

## 7. Payments closure

Webhook events now carry processing token, expiry and attempt count. Only `processedAt` receives duplicate 200; a live concurrent claimant gets retryable 503; an expired/legacy claim is acquired atomically; completion/release are token-bound. Focused unit lease tests passed 5/5, payment conflict suites passed 34/34, and the database-backed payment/adversarial suites passed inside the full E2E run. Stripe-mock verifies request shapes and mapping only; it is not real Stripe evidence.

## 8. Provider closure

Local immutable stand-ins passed 12/12: Stripe mock 4, S3-compatible storage 5, storage cleanup 1 and Mailpit SMTP 2. The full Stripe-code-path E2E file passed 5/5. Real R2, SMTP deliverability/DNS authentication, Google production OAuth and Stripe test/live accounts were not exercised and remain owner/provider gates.

## 9. Web closure

Current local evidence: typecheck PASS, lint PASS, 255/255 unit tests PASS and production build PASS. The public apex returned HTTPS 200 from Vercel on 2026-11-03. Authenticated Vercel project/deployment/environment inspection was blocked by team authorization, so the deployed artifact, environment and exact commit cannot be confirmed. No new browser acceptance run was performed on this candidate.

## 10. Mobile closure

Static literal route matching passed 70/70, but mobile is **not a production release artifact**. It exposes a real seeded administrator credential/demo path and only cosmetically changes roles after acquiring the privileged JWT. Its JSON/AsyncStorage refresh design conflicts with the cookie-only production API, and refresh can target a compile-time tunnel while normal calls use a runtime override. Codex did not edit Claude-owned mobile code; exact handoff and signed-device acceptance are in `CLAUDE_INTERFACE_FINDINGS.md`.

## 11. Infrastructure and deployment

KVM shell syntax/shellcheck, Compose modes/policies, runtime/migration role split, Caddy validation and workflow lint passed. The final local API image built successfully as `umrah-connect-api:closure-local-20261104-final`, manifest-list digest `sha256:7776d5dcf11fa31773d2649589271c9a249131638d0e4bbfe58d5042a115c42d`. This local image was not pushed or deployed. No KVM or production environment was mutated.

## 12. CI/CD and supply chain

GitHub actions and provider stand-ins are pinned; checkout credentials are not persisted. Workflows lint locally, but they are not on the default branch and have no remote candidate run/required-check evidence. `pnpm audit --prod` waited on the registry advisory endpoint for more than two minutes and was terminated without a result; this gate is BLOCKED, not PASS. Some PostgreSQL/Caddy/actionlint image tags remain mutable and are P2 reproducibility work.

## 13. Security/red-team result

No current API P0 exploit was confirmed in source/E2E review. Open release blockers are the two mobile P1s and the historical Render credential whose last safe provider status evidence was active on 2026-10-01. Open P2 risks: unproven KYC object existence/integrity, fail-open nontransactional security audit logging, webhook resource throttling, AsyncStorage tokens and remaining mutable image tags. This is not a production penetration-test result.

## 14. Verification ledger

PASS: web typecheck/lint/255 unit/build; API typecheck/lint/214 unit/build; provider 12/12; focused payment conflicts 34/34; mobile literal routes 70/70; A12 31/31; RLS 138/138; full E2E 552/553 with the sole fixed-timeout test then passing 12/12 independently at a 120-second ceiling; KVM/Compose/Caddy/actionlint; final API container build; `git diff --check`.

BLOCKED/NOT RUN: production database drift/restore, real providers, dependency advisory result, remote protected CI, authenticated Vercel configuration, KVM deploy/rollback, current Render revocation, browser run on this candidate, simulator/physical-device/signed mobile acceptance, manual business/brand acceptance.

The original full E2E command is not labelled PASS because one credential sweep exceeded 60 seconds (552 passed, 1 timeout). The exact file then passed 12/12; its credential sweep took 104.6 seconds.

## 15. Public DNS/TLS reality

On 2026-11-03, `umrahconnect.io` resolved to `216.198.79.1` and served HTTPS 200 from Vercel. `www.umrahconnect.io` CNAMEd to apex but failed normal certificate hostname verification. `api.umrahconnect.io` had no A/CNAME record. Therefore public API/TLS and canonical `www` acceptance fail.

## 16. Owner/provider blockers

The ordered, account-specific list is `OWNER_ACTIONS.md`. Highest priority: Render revocation/deletion; mobile P1 correction and credential rotation; KVM/DNS/TLS; Vercel environment/proxy; R2/off-site backup; SMTP/SPF/DKIM/DMARC; Google OAuth; Stripe test then separately authorized live mode; monitoring; brand asset; protected remote CI.

## 17. Rollback and recovery

Application rollback uses the previously recorded image/build digest and commit. Database migrations are never automatically reversed; use a reviewed forward fix or an owner-authorized restore after impact analysis. Production promotion stops on any P0/P1, drift, failed backup, tenant leak, money-integrity error, invalid TLS, broken refresh flow or missing alert path. Target-host backup/restore and failed-release rollback drills are still required.

## 18. Manual acceptance required

After blockers close, the owner must accept exact deployed artifacts across public web, signed iOS/Android physical devices, real provider test flows, tenant/role boundaries, money/refund/replay paths, backup restore and alert/recovery. Test providers, previews, builds and local suites do not substitute for this evidence.

## 19. Final decision

**BLOCKED — mobile production authentication/credential P1s and unresolved owner/provider activation**

Engineering closure is materially stronger, but the system is neither a production release candidate nor production ready. Do not deploy or issue a readiness certificate until `OWNER_ACTIONS.md` and `PRODUCTION_ACCEPTANCE.md` are fully evidenced for the exact artifacts.
