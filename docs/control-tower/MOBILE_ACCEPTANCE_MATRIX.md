# Mobile acceptance matrix (Android + iOS)

Branch `closure/claude-experience`, 2026-11-04. App `com.umrahconnects.mobile` 0.1.0 (build 1), Expo SDK 54, React Native 0.81.5.

**How each row was checked**

- **iOS-JS:** the app's JavaScript in Expo Go 54.0.7 on the iPhone 17 simulator (iOS 27), against the local API (`http://localhost:4000/api/v1`). Same JS and the same native modules (SecureStore, WebBrowser), but not our native shell.
- **iOS-Release:** our own native Release build (Xcode 27.2, iOS simulator SDK, unsigned) with the production API URL baked in. The production API does not exist yet, so only behaviour that needs no server can pass here.
- **Android:** release AAB and APK built (Gradle, arm64-v8a and armeabi-v7a, signed with the Android debug key). Neither has been installed on a device or emulator yet: memory and disk on this Mac were exhausted.

**Verdicts**

- **PASS:** observed working, with evidence.
- **FAIL:** observed broken.
- **BLOCKED:** could not be run here; the reason is given.
- **NOT RUN:** possible here but not done.

Screenshots are in the session scratchpad `mobile/` folder (not in git); numbers refer to file prefixes.

| Check | iOS | Android | Evidence / note |
|---|---|---|---|
| Install | PASS (iOS-Release, simulator) | BLOCKED | Release .app installs with `simctl install`. Android needs a device, or an emulator with free RAM and disk |
| Launch | PASS (iOS-Release) | BLOCKED | `32`: the first Release launch failed under Xcode 27 ("UIScene life cycle is required"); fixed by `plugins/with-ios-scene-lifecycle.js` |
| Release config guard | PASS (iOS-JS `--no-dev`) | PASS (static) | `23`: a localhost URL in a production bundle shows "App configuration error". The APK bundle contains `api.umrahconnect.io`; tunnel and localhost strings appear only in the validator blocklist |
| Login | PASS (iOS-JS: operator, hotel, traveler) | BLOCKED | `02`, `11`, `16`. iOS-Release cannot log in until the production API exists |
| Session restore after relaunch | PASS (iOS-JS) | BLOCKED | Operator: kill and relaunch returned to the dashboard |
| Dashboard figures from the API | PASS (iOS-JS) | BLOCKED | Operator figures matched the API exactly; hotel all zeros, as the API reports |
| Navigation / role-gated modules | PASS (iOS-JS) | BLOCKED | Hotel sees only permitted modules; a deep link to bookings shows "Not available for your account" (`14`) |
| Deep links: cold start | PASS (iOS-Release) | BLOCKED | `36`: `umrahconnect://forgot-password` opens the reset screen from a closed app |
| Deep links: warm | PASS (iOS-Release) | BLOCKED | `umrahconnect://forgot-password` pushes the reset screen over sign-in |
| API connectivity / offline | PASS (iOS-JS) | BLOCKED | `20`–`22`: with the API on a dead port, screens show an offline state with retry |
| Documents | NOT IMPLEMENTED | NOT IMPLEMENTED | No picker dependency and no confirmed traveler-documents list endpoint; web only for now |
| Payments | PASS (read-only status, iOS-JS) | BLOCKED | Invoices and payment status come from the server. Paying is web-only (the checkout returns a Stripe `clientSecret`, not a hosted URL) |
| Profile | PASS (iOS-JS) | BLOCKED | No role switcher (`06`) |
| Forgot password | PASS (screen, iOS-Release); API contract checked with curl | BLOCKED | Submitting from the app was not exercised against a live mail driver |
| Google sign-in | PASS (disabled and unknown states) | BLOCKED | Local API has Google disabled; the production build shows "Couldn't check whether Google sign-in is available". The real flow needs E6 (Google OAuth client) |
| Logout | PASS (iOS-JS) | BLOCKED | Returns to sign-in; back-swipe reopens nothing (`10`) |
| Token clearing | PASS (code + unit tests); iOS-JS logout | BLOCKED | Tokens live only in SecureStore (`lib/session.ts`); cleared on logout and on refresh failure; legacy AsyncStorage keys purged on launch |
| Network failure | PASS (iOS-JS) | BLOCKED | See API connectivity |
| Session expiration | PASS (unit tests: single-flight refresh, sign-out on failure) | BLOCKED | Not waited out in real time. Locally the API returns no refresh token in the body (`AUTH_REFRESH_TOKEN_IN_BODY=false`), so sessions end after about 15 min; production `.env` sets it `true` |
| Background / foreground | NOT RUN | BLOCKED | |
| Relaunch | PASS (iOS-JS and iOS-Release) | BLOCKED | |

## Owner run on real devices (after the KVM API is live)

1. **Android:** install `umrah-connect-0.1.0-1-debugsigned.apk` with `adb install`. Then walk every row above with one operator, one hotel and one traveler account.
2. **iOS:** needs an Apple Developer account and signing. Then build with `eas build -p ios`, or archive in Xcode, and walk the same rows through TestFlight.
