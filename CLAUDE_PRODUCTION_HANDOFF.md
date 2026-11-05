# Claude production handoff: web, mobile and the API contracts they need

- **Branch:** `closure/claude-experience`, cut from `finalize/ready-to-go` at `8276f8f`. Codex's `a306835` is merged in at `4a10407`.
- **Date:** 2026-11-05.
- **Scope:** `apps/web`, `apps/mobile`, docs, and API changes under `platform/` that the product flows proved necessary. Each API change has an e2e test.
- **Not done here:** nothing was deployed, `main` was not touched, and no provider account was changed.

## 1. API changes Codex needs to review

They change contracts, so read them before integrating.

| Commits | Change | Contract effect |
|---|---|---|
| `0f37376` | Refund routes go through the idempotency interceptor. | `POST /payments/:id/refund` and `POST /finance/payments/:id/refund` honour `Idempotency-Key`: 24 h retention, same key and body replays, changed body returns 409. |
| `0f37376` | A booking deposit needs `finance:payment:process` and writes a `booking_deposit` payment row. | A non-zero `depositAmount` without the permission is 403. Invoice generation moves that row to the invoice, so it is not counted twice. |
| `0f37376` | Native refresh path. | `X-UC-Client: native` with **no** `Origin` header returns the refresh token in the body and sets no cookie. Browsers always send `Origin` on POST, so a page cannot use it. Production still requires `AUTH_REFRESH_TOKEN_IN_BODY=false`. |
| `98fdeca` | Document links check that the file exists. | `GET /documents/*/url` is 404 when the object is gone (HeadObject on R2/S3, disk on local). Only a 404 counts as missing. **Not exercised against a real bucket.** |
| `564997c`, `9b91d51`, `62640bc`, `659d2d0` | Refresh token families. Additive migration `20261105000000_refresh_token_families`. | See section 2. |
| `e819c28`, `2358e05` | Refund balance check. | Optional `?expectedRefundedCents=` on both refund routes. If the refunded total has moved: 409 `REFUND_BALANCE_CHANGED`. It is a query parameter so it stays out of the idempotency fingerprint. |
| `99045e9` | Provider refund reference. | Now `payment:refundedTotal`, without the amount, so a different amount can't pass as a new refund until the total moves. **Tradeoff:** a refund the provider itself failed can only be retried at the same amount until the provider's key expires. |
| `b135d4a`, `8e58027`, `1cb5ee5` | Replacement invoices. | Settled payments move from a void or cancelled customer invoice in the same currency, and the old invoice's paid total drops. While a payment is under open dispute, a replacement is refused with 409. |
| `c84822f`, `0d3a2b2`, `a4c6950`, `ea94f2b` | Legacy visa document JSON. | Imported once, before first read or add. If rows already exist they win, and the dropped list is written to `audit_logs` in the same transaction (`metadata.legacyDocumentsCleared`). |
| `0d3a2b2` | KYC keys and file streams. | A KYC key must be exactly `kyc/<org>/<file>`. Signed downloads use `pipeline`. |
| `1b0bf62` | Idempotency interceptor. | If storing the result fails after the work is done, the key stays claimed instead of being released. `Idempotent-Replay` is now a CORS exposed header. |

## 2. Session rules

A refresh token belongs to a **family**: one sign-in on one device. A family has one live token at a time. Every refresh and every revocation of a user's tokens takes the same per-user advisory lock (`auth/session-lock.ts`). Any new code that revokes refresh tokens must take it too.

| What is presented | What happens |
|---|---|
| A live token | It rotates. |
| A token signed out or revoked (`rotatedAt` null) | 401. Nothing else happens. |
| A token rotated within 5 minutes, family alive | Answered with a new token. The live token it replaces counts as rotated. |
| A token rotated more than 5 minutes ago | That family ends and all access tokens must renew. The user's other devices renew and stay signed in. |

**This narrows an earlier rule.** Reuse used to revoke every session of the user. It now ends the affected family and forces access tokens to renew, because the old rule let one offline phone sign a user out everywhere. To restore the old behaviour, change `endFamilyAfterReuse`.

**Accepted limits, not fixed:**
- A phone that loses a refresh answer and retries more than 5 minutes later is signed out on that device.
- A stalled duplicate that reaches the server after its replacement has been used can sign that one device out at its next refresh.

A red-team pass rated these two as P1 because they force a sign-in. I treat them as acceptable tradeoffs of rotation with reuse detection: only one device is affected, no data is lost, and telling them apart from theft would widen a thief's window. That is an owner decision if you weigh it differently.

## 3. Web

- `h1` kept on every not-found, other-organization and failed detail page.
- Selected state exposed on 9 filter strips and pilgrim tabs. Signup moves focus, and toast contrast is 4.5:1.
- CSP is **enforced**, with no violations in the crawl and journeys. It keeps `'unsafe-inline'` for scripts, so it doesn't stop an injected inline script.
- The access token is in memory plus that tab's `sessionStorage`. Memory-only was tested and rejected, because rapid reloads ended the session. A live XSS can still read `sessionStorage` or call `/auth/refresh`.
- Tabs share refresh and sign-out through Web Locks with a storage-lease fallback. An unreachable API no longer reads as an ended session.
- A missing document file shows a message in the app, not raw JSON in a new tab.

**Refunds:**
- A refund sends the balance the person saw, and the server refuses it if that balance has moved.
- An attempt with no definite answer is held per payment and per user, written before sending. Reopening the dialog resumes it with the fields locked.
- Only a refusal from the handler releases it. A 401, 403 or 429 comes from guards that never saw the key.
- "Start a new refund" is a deliberate way out.

**Build-time setting:** `S3_PUBLIC_MEDIA_HOST` or `S3_PUBLIC_BASE_URL` must be set when the web app is built. It decides which image host CSP and `next/image` allow. Without it, uploaded images on R2 are blocked. Google profile pictures are probably blocked too, and the page shows its fallback.

## 4. Mobile

- **Sessions:** tokens are only in `expo-secure-store`. A refresh that finishes after sign-out can't save tokens or end a newer session.
- **Documents:** visa documents can be listed, added, uploaded with `expo-document-picker`, replaced, opened through short-lived links and deleted.
- **Payments:** the app hands off to the website and then shows what the server reports. It never claims an outcome.
- **Added:** service requests, linked trips, received bookings, list search.
- **Web-only, shown as such:** card entry, KYC, packages, budget plans, platform admin, invoice issue/void/refund/record, booking edits, hotel bookings, transport assignment and scheduling, ticket edit and delete.
- **Search gaps:** groups, hotels, transport and social have no search. Marketplace search covers only the first 50 listings.
- **Google sign-in:** off by default on mobile. It needs verified App Links and Universal Links, so it needs the owner's Team ID and SHA-256. The sign-in error redirect belongs to that same work.

**Open product questions:**
- There is no traveler document endpoint, and `GET /compliance/visas` is 403 for travelers. The trips API is status-only by design (D-022).
- `POST /pilgrims/:id/documents` takes only a `fileUrl`.

## 5. Open items below P1

**Money:**
- `generateInvoice` has no lock or unique index, so two people at the same moment can create two live invoices. Its live-invoice lookup doesn't filter on type, and `backed` sums across currencies.
- A refund call with neither a key nor `expectedRefundedCents` gets no protection. No web caller omits them.
- A DB error after commit on the manual refund can release the key. The manual refund route also drops the reason the dialog requires.
- `refund()` takes no invoice lock, so a concurrent payment event can leave `paidCents` stale until the next event.
- `POST /finance/invoices` with a `bookingId` ignores an existing deposit, and a booking-level intent captured after `generateInvoice` isn't put on the invoice. No client was found sending either.
- A killed request leaves its key claimed, so retries get `IDEMPOTENT_REQUEST_IN_PROGRESS` until the 24 h expiry. "Start a new refund" is the way out.
- A pending Stripe refund that later fails stays recorded as refunded, since only `charge.refunded` is consumed. Suspected, not confirmed.

**Other:**
- Refresh throttle is 60 per 5 minutes per IP, read from source and not measured. A busy shared office could hit it. The app then says it could not confirm the session and doesn't sign anyone out.
- Moves made by `generateInvoice` write no ledger entry. The cleared-legacy audit row has no actor and skips the Kafka archive.
- A legacy entry with an invalid `addedAt` would fail the import every time. An application whose rows were all deleted but whose legacy JSON remains would re-import. Only older data can be in either state.
- Visible cosmetics: a double border on the `/pilgrims` search, two toasts on a double-clicked invite, an unneeded collapse button in the mobile drawer, a blank back label on some deep-linked mobile screens, and "1 records".

**Before the first deployment, if any older data is migrated:** look for visa applications with non-empty `documents` JSON that also have document rows. The handoff assumption is that the first KVM deployment starts from an empty database, and nothing under `infrastructure/kvm/` runs a seed. Never run `db:seed` or `seed-demo-roles.ts` against production.

## 6. Native builds

See `docs/control-tower/MOBILE_ACCEPTANCE_MATRIX.md` for the item-by-item evidence.

Built from `ea94f2b`. `apps/mobile` has no changes between that commit and the end of this branch. `com.umrahconnects.mobile`, version 0.1.0 (build 1).

| Platform | Result |
|---|---|
| Android | `bundleRelease` and `assembleRelease` succeed (Gradle 8.14.3, JDK 17, arm64-v8a and armeabi-v7a). **Signed with the Android debug key: not Play-uploadable.** |
| iOS | Release build for the simulator succeeds (Xcode 27.2, unsigned). **No device archive: there is no Apple signing identity on this Mac.** |

Artifacts, outside git, in `~/Projects/umrah-connects-artifacts/mobile-2026-11-05/`:
- `umrah-connect-0.1.0-1-debugsigned.aab`: SHA-256 `bbd8f13e517ec36c49c4b4906cdc62d8ae03b234e5617eb81c435bc863d458f5`
- `umrah-connect-0.1.0-1-debugsigned.apk`: SHA-256 `8b2ca26b49f8278712eb88efb139b0f19da812aa455aae941544642a4a44bc6f`
- `umrah-connect-0.1.0-1-ios-simulator-release.app.zip`: SHA-256 `122af159cfcd4dcaaa190b3d130caae50d057bf58540ce139099dc550538579d`

**Rebuild:** `ios/` and `android/` are generated and git-ignored.

```bash
cd apps/mobile
EXPO_PUBLIC_API_URL=https://api.umrahconnect.io/api/v1 EXPO_PUBLIC_WEB_URL=https://umrahconnect.io npx expo prebuild
```

On this Mac, unset any `ANDROID_SDK_ROOT` that points at Homebrew, and use `-gpu auto` for the emulator. `-gpu host` renders black on API 36 here, and `swiftshader_indirect` starves under load.

## 7. Final verification, on `99045e9`

| Check | Result |
|---|---|
| API lint and `tsc` | Clean |
| API unit tests | 219 of 219 |
| API end-to-end | 561 passed, 5 skipped, 0 failed. The 5 are the stripe-mock file, which needs a mock server that wasn't run here. |
| Web lint and `tsc` | Clean |
| Web unit tests | 305 of 305, run with a 60 s timeout. At the default 5 s, a few dynamic imports timed out while the Mac's load average was above 30. |
| Web browser journeys | 264 of 264, 24 of them simulated with request interception. |
| Mobile lint and `tsc` | Clean |
| Mobile unit tests | 76 of 76 |

**The route crawl ran on the build just before `2358e05`:** 203 internal links with 0 broken, axe 588 page visits with 0 rules violated, 588 page visits at 5 widths with 0 failures, and 96 dialogs with no problems. Later web changes touch only the refund request and its dialog, which the journeys cover.

**Red-team:** four independent read-only passes. Every finding they confirmed at P1 was fixed, except the two forced sign-outs accepted in section 2. **The fixes from the last pass (`659d2d0`, `99045e9`) were tested but not independently reviewed again.**

**Not exercised anywhere:**
- A real Stripe account or live webhook, real SMTP delivery, and R2.
- A real phone or tablet, a signed build, or the production API.
- A screen reader, Safari, Firefox, 200% zoom or right-to-left layout.
