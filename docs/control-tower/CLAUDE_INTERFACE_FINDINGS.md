# Claude/mobile interface findings

Status: **both P1s below are fixed on `closure/claude-experience`**. They described the old mobile code. Keep this file until Codex has merged that branch and confirmed the checks at the end.

## P1: real administrator credential in the production mobile path. Fixed.

The login screen and `apps/mobile/hooks/use-api.ts` used to sign demo personas in to the seeded `admin@alharamain.sa` account with a bundled password and change only the displayed role.

- **Now:** the credential, prefill and role buttons are gone. Roles come only from `GET /auth/me`.
- **Still for the owner:** the seeded account must not exist in any reachable environment. Never run `db:seed` or `seed-demo-roles.ts` against production.

## P1: production refresh and origin contract mismatch. Fixed.

The API requires `AUTH_REFRESH_TOKEN_IN_BODY=false` in production, while the old client expected a refresh token in JSON, kept it in AsyncStorage, and could send it to a compile-time tunnel URL.

- **Now, on the API:** `X-UC-Client: native` with no `Origin` header gets the refresh token in the body and no cookie, whatever that setting says. Browsers always send `Origin` on POST, so a page cannot use this path.
- **Now, on mobile:** tokens are only in SecureStore, login, API and refresh share one configured origin, and a release build rejects http, localhost and tunnel URLs. There is no user-editable server.

## Checks still open on signed production builds

These need the live API and owner signing, so they cannot be done on this Mac:

1. Confirm the former administrator email and password are rejected by every reachable environment.
2. Login, expire access, refresh, force-stop and restart, logout, logout-all and revoke sessions against the production API.
3. Confirm bearer credentials are absent from logs and backups on a real device.

Done locally on debug and simulator builds: see `docs/control-tower/MOBILE_ACCEPTANCE_MATRIX.md`. In the release APK, a search for the tunnel and localhost strings found 2 matching lines, and the source has them only as constants in `lib/pure/config.ts`: the development default and the release blocklist.

The literal route inventory audit (`audit/mobile-api-contract-audit.mjs`) is route-shape evidence only. It predates the screens added on this branch, so rerun it after merging.
