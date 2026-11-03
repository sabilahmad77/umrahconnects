# Claude production handoff: web and mobile closure

- **Branch:** `closure/claude-experience`, cut from `finalize/ready-to-go` at `8276f8f`.
- **Date:** 2026-11-04.
- **Scope:** `apps/web`, `apps/mobile` and docs. **No file under `platform/` was changed.**

## 1. Commits on this branch

| Commit | What |
|---|---|
| `26bfb68` | Mobile: SecureStore sessions, one runtime API config, server-authoritative roles, real data, Google sign-in, parity screens |
| `acd7fef` | Mobile: Expo SDK 54 package versions aligned (babel-preset-expo 54, RN 0.81.5) |
| `7b6c6f9` | Mobile: unused Android storage and overlay permissions blocked |
| `e7043dc` | Mobile: unused Face ID usage string removed |
| `8eb9872` | iOS: config plugin raises pod deployment targets to 15.1 (Xcode 27) |
| `f674ad2` | iOS: UIScene life cycle adopted (Xcode 27 launch failure) + forgot-password back link |
| `0013a46` | Web: session-boundary cache clearing, idempotency hashing, native dialogs replaced, login validation, route crawler |
| *(next commit)* | Red-team regression fixes: Google app-handoff gate (N1), booking double-tap guard (N3), EAS API URL; this handoff and `docs/control-tower/MOBILE_ACCEPTANCE_MATRIX.md` |

## 2. Web

**Fixes**
- **Cross-user cache leak (P1, red-team W1):** the React Query cache is cleared on every session end and before a new session loads. Code: `lib/session-data.ts`. Test: `tests/session-boundary.test.ts`.
- **Request bodies in localStorage:** idempotency entries are named by a hash, never the request body (passport numbers), and cleared on logout. Session cookies are `Secure` on https.
- **Native dialogs:** 16 `confirm()` calls replaced by the app ConfirmDialog (`useConfirm()`), with a test guarding against new ones.
- **Login validation:** app-owned field errors with ARIA. Signup uses `noValidate`. Visa upload shows progress. The sidebar overflow is visible again.
- **Deposit field:** the booking deposit field only appears with `finance:payment:process`. Refund calls send an `Idempotency-Key`.

**Route crawler:** `apps/web/scripts/route-crawl.mjs` (`CRAWL_PASSWORD=… node scripts/route-crawl.mjs`). Final run against all 87 routes:
- **Accounts:** the signed-out visitor plus 9 seeded accounts (8 roles).
- **Visits:** 641, 0 failures.
- **Links:** 149 internal links, 0 broken.
- **Access:** every forbidden page renders the deliberate access state.
- **Expired sessions:** land on `/login?reason=session-expired`.
- **Responsive:** 82 page/width checks at 375, 768 and 1280: no horizontal overflow.

**Checks:** lint clean; `tsc` clean; 262/262 unit tests; `next build` 82/82 pages.

**Open (P3):** detail pages with a missing or other-tenant record show the error alert without an `h1`.

## 3. Mobile

**Every historical prototype finding was confirmed and fixed:**
- Tokens in AsyncStorage.
- Hard-coded `trycloudflare` fallback and user-editable server override.
- Refresh calls using a different base URL.
- Client persona switching.
- Hard-coded trends.
- Google and forgot-password implemented as `Alert`s.
- Forced tenant at login.

**New red-team findings fixed:**
- **P0:** demo chips that signed in as the real operator admin with a bundled password.
- **P1:** fake "Booking confirmed / Total paid" screens with an invented 15% tax.
- Error states shown as empty lists.
- **Double tap (N3):** a double tap on "Request booking" could create two requests. Now an in-flight guard plus an `Idempotency-Key` that is reused when the same request is retried.
- **EAS profiles:** the `preview` and `production` profiles now set `EXPO_PUBLIC_API_URL`.

The red-team regression pass at `0013a46` confirmed M1–M5 and M7–M10 fixed, M6 client-side fixed, and W1 and W3 fixed.

**How it works now:**
- **Sessions:** tokens only in `expo-secure-store` (`lib/session.ts`); legacy AsyncStorage keys are purged on launch.
- **API config:** `lib/config.ts` + `lib/pure/config.ts`. A release build with a missing, http, localhost or tunnel URL shows a configuration-error screen.
- **Refresh:** single-flight on the active base URL. When refresh fails, the store signs out and clears the query cache.
- **Roles and modules:** only from `GET /auth/me` (`lib/pure/access.ts` mirrors the web route rules).
- **Google, implemented but OFF by default.** The app opens the system auth browser on `/auth/google/start?returnTo=/auth/mobile`. The web `/auth/callback` forwards the unspent one-time ticket to `umrahconnect://auth/google`, and the app exchanges it at `/auth/google/exchange`.
  - **Why it is off:** red-team N1 (P1). Any app can register a custom scheme, and an attacker can start the flow by sending the victim a link, so binding the ticket to the initiator would not help.
  - **Two switches, both off:** web `NEXT_PUBLIC_MOBILE_GOOGLE_HANDOFF=enabled` (without it, the page neither forwards nor spends a mobile ticket) and app `EXPO_PUBLIC_GOOGLE_MOBILE_HANDOFF=enabled` (without it, the button explains Google sign-in is web-only for now).
  - **To turn it on safely:** return through verified Android App Links / iOS Universal Links (`https://umrahconnect.io/auth/mobile-callback` with `/.well-known/assetlinks.json` and `apple-app-site-association`). That needs the owner's Apple Team ID and the Play app-signing certificate SHA-256.
  - Google on the web is unaffected.

**Parity:** see `docs/control-tower/MOBILE_ACCEPTANCE_MATRIX.md` for each item's status.
- **Implemented:** dashboards per role, bookings, marketplace listing and request (server-priced), my bookings, visa status, notifications, invoices and payment status, profile.
- **Web-only:** paying (the checkout returns a Stripe `clientSecret`), documents, platform admin.

**Checks:** `tsc` clean; `expo lint` clean; 26/26 node unit tests; `expo install --check` aligned (only the react-navigation minors are newer than Expo's pins).

## 4. Native builds

| Platform | Result |
|---|---|
| Android | `bundleRelease` + `assembleRelease` **succeeded** (Gradle 8.14.3, JDK 17, arm64-v8a + armeabi-v7a), `com.umrahconnects.mobile` versionCode 1 / 0.1.0. Permissions: INTERNET, VIBRATE, USE_BIOMETRIC/USE_FINGERPRINT (declared by expo-secure-store). Production URL baked in; no tunnel, localhost or demo credentials in the bundle. **Signed with the Android debug key: not Play-uploadable.** Not yet installed on a device. |
| iOS | Release build for the simulator (Xcode 27.2, iOS 27.2 SDK, unsigned) **succeeded and launches**, after two Xcode 27 fixes in config plugins. Cold and warm `umrahconnect://` deep links verified. Device archive not attempted: no Apple signing identity on this Mac. |

**Artifacts** (outside git) in `~/Projects/umrah-connects-artifacts/mobile-2026-11-04/`:
- `umrah-connect-0.1.0-1-debugsigned.aab`: built from `1087c56`, SHA-256 `f68a95832a153672a963cd89f75a1eb9d885e23260e858b3bfefd85f560d92c1`
- `umrah-connect-0.1.0-1-debugsigned.apk`: built from `1087c56`, SHA-256 `f49beac56820ea43a770f86f6d4afbe73f56e6020a889eb6c7d02c45fa4d7d6e`
- `umrah-connect-0.1.0-1-ios-simulator-release.app.zip`: built from `f674ad2` plus the forgot-password fix, so without the N1 gate and N3 guard; rebuild before relying on it

**Rebuild:** the `ios/` and `android/` folders are generated and git-ignored:

```bash
cd apps/mobile
EXPO_PUBLIC_API_URL=https://api.umrahconnect.io/api/v1 npx expo prebuild --clean
```

## 5. For Codex (backend contract items; none implemented here)

1. **B1 (P1, still open):** a repeated partial refund can pay out twice. `/payments/:id/refund` and `/finance/payments/:id/refund` are excluded from idempotency. Honour the `Idempotency-Key` the web now sends (`payments.service.ts:1206-1236`, `finance.service.ts:762-790`). The web key is per click (it survives the token-refresh replay), so the server also needs its own guard, for example refusing a second refund while one is pending on the same payment.
2. **B2 (P1, still open server-side; web hides the field):** a non-zero `depositAmount` on booking create is accepted without `finance:payment:process` and shows the booking as paid with no payment record (`bookings.service.ts:132-160`). Reject it, or record a real payment.
3. **Native refresh token:** with `AUTH_REFRESH_TOKEN_IN_BODY=false` (local `.env`), login returns no refresh token, so mobile sessions end at access-token expiry. Add a per-client opt-in (for example a header from the native app) so the body carries it regardless of the web cookie setting. The production example already sets `true`.
4. **N4:** with `AUTH_REFRESH_TOKEN_IN_BODY=true` (the production example), the **web** login body also carries the 30-day refresh token, which undercuts the httpOnly cookie. Return it in the body only to native clients (the same per-client opt-in as item 3).
5. **Google error from mobile:** when sign-in fails, the API redirects to web `/login?error=`, so the mobile auth browser never returns to the app. Carry the mobile origin in OAuth state so errors can be forwarded to `umrahconnect://auth/google#error=…`.
6. **Mobile payments:** pick a hosted checkout URL (for example Stripe Checkout) or the Stripe native SDK.
7. **Stat units:** `compliance/visas/stats.successRate` is a 0–1 ratio, while `reports/visa.successRate` is a percentage.
8. **W2 rest:** nothing server-side reads the `accessToken` cookie. Recommend memory-only access tokens plus the httpOnly refresh cookie, and a CSP, report-only first. Draft below, derived from the code and not yet browser-tested; dev also needs `'unsafe-eval'`:

   ```
   default-src 'self'; script-src 'self' 'unsafe-inline' https://js.stripe.com; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https://ui-avatars.com https://*.umrahconnect.io; font-src 'self' data:; connect-src 'self' https://api.stripe.com; frame-src https://js.stripe.com https://hooks.stripe.com; frame-ancestors 'none'; base-uri 'self'; form-action 'self'; object-src 'none'
   ```

## 6. Remaining risks
- **Mobile Google sign-in:** stays off until verified links exist (see section 3).
- **Demo accounts:** the demo password still works on the local API. Nothing under `infrastructure/kvm/` runs a seed (checked 2026-11-04), and the first KVM deployment starts from an empty database. Never run `db:seed` or `seed-demo-roles.ts` against production.
- **Not exercised end to end:** iOS-Release and Android against a live API (the production API does not exist yet). Mobile logins were exercised in Expo Go against the local API.
- **Long-term iOS fix:** the Xcode 27 scene-lifecycle fix is a local config plugin. Re-check it on each Expo SDK upgrade; newer SDKs ship their own scene support.
