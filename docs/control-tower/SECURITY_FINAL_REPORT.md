# Production closure security report

Status date: 2026-11-04. Release verdict: **BLOCKED**.

## Closed in this branch

- Production rejects refresh tokens in JSON, disabled throttling, non-SMTP mail, invalid provider modes, incomplete R2/S3 configuration, non-HTTPS public storage bases and incomplete Stripe configuration.
- All three demo seed entry points refuse exact production mode before database work.
- False-success deletes/unassigns now return not-found when no row changed, with regression tests.
- Stripe webhook processing now uses an additive durable lease (`processing_token`, expiry, attempt count), token-bound completion/release, retryable concurrent handling and stale-lease takeover. Only a completed event is acknowledged as a duplicate.
- CI actions and provider stand-ins are pinned to reviewed immutable references; checkout credentials are not persisted.

## Open release blockers

1. **P1:** mobile production bundles expose a seeded administrator credential/demo login path.
2. **P1:** mobile refresh-token storage/contract and runtime-origin selection are incompatible with the hardened production API and can misroute credentials.
3. **P0 policy/security blocker, current state unconfirmed:** the historical Render key was provider-verified active on 2026-10-01. It was not retrieved or retested. Provider-side revocation/deletion evidence is mandatory.

## Open P2 risks

- KYC submission accepts tenant-prefixed client references without proving a server-issued upload record/object exists.
- Security audit writes fail open and are not transactionally coupled to critical mutations.
- Stripe webhook bypasses application throttling; an edge/application resource policy is still needed.
- Mobile bearer tokens are persisted in AsyncStorage.
- Some production/CI base images still use mutable major/minor tags.

No confirmed current API P0 exploit was found in source review. That bounded statement is not a production penetration-test result and does not cover provider configuration, signed mobile binaries, deployed infrastructure or current leaked-credential status.
