# Claude/mobile interface findings

Status: **handoff required; Codex did not edit `apps/mobile`**.

## P1 — real administrator credential in production mobile path

`apps/mobile/hooks/use-api.ts` logs all demo personas into the real seeded `admin@alharamain.sa` account with a hard-coded password and then changes only the locally displayed role. `apps/mobile/app/(auth)/login.tsx` pre-fills/exposes the same credentials and role buttons. A server JWT is not reduced by changing client display state. If the account exists on any reachable backend, an unauthenticated user can acquire its actual operator-admin authority.

Required correction: remove the credential, prefill and demo role controls from production bundles; rotate/delete the seeded account in every reachable environment; use a separate non-production flavor and synthetic non-privileged identities for demos.

## P1 — production refresh and origin contract mismatch

The API now correctly requires `AUTH_REFRESH_TOKEN_IN_BODY=false` in production. The mobile client expects refresh tokens in JSON and persists them in AsyncStorage. Its interceptor sends refresh requests to a compile-time URL even when normal requests use a user-selected runtime override; the baked fallback is a TryCloudflare tunnel. This makes production session renewal incompatible and can route credentials to a different host.

Required correction: implement a mobile-appropriate secure refresh design, store credentials in SecureStore/Keychain/Keystore, bind login/API/refresh to the same allow-listed origin, and remove user-editable production origins and tunnel fallbacks.

## Verification contract

On signed production iOS and Android builds:

1. Confirm the former administrator email/password and tunnel hostname are absent from bundle/source-map searches and rejected by every reachable environment.
2. Login, expire access, refresh, force-stop/restart, logout, logout-all and revoke sessions.
3. Prove every auth request reaches the single configured production API without printing tokens.
4. Attempt a hostile origin override and confirm it is impossible or rejected.
5. Confirm bearer credentials are absent from AsyncStorage, logs, backups and debug state.

Literal route inventory audit: `audit/mobile-api-contract-audit.mjs` matched 70/70 statically discoverable mobile calls to the committed API route inventory. This is route-shape evidence only; it does not close the authentication, runtime-origin, device, semantic or signed-build gates.
