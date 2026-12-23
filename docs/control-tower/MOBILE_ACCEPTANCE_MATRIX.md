# Mobile acceptance matrix (Android + iOS)

Branch `closure/claude-experience`, 2026-11-05. App `com.umrahconnects.mobile` 0.1.0 (build 1), Expo SDK 54, React Native 0.81.5. `apps/mobile` has no changes after `ea94f2b`.

**How each row was checked**

- **iOS-JS:** the app's JavaScript on the iPhone 17 simulator (iOS 27), against a local API.
- **iOS-Release:** our native Release build for the simulator (Xcode 27.2, unsigned) with the production API URL baked in. The production API does not exist yet, so only behaviour that needs no server can pass here.
- **Android-Release:** our release APK (debug-key signed, production API URL) on an arm64 Android 36 emulator. Same limit as iOS-Release.
- **Android-Debug:** our debug APK with Metro on the same emulator, against a local API at `10.0.2.2:4100` with 45-second access tokens. This covers signed-in behaviour, since a release build refuses local addresses by design. The API was at `9b91d51`, before the last two auth and refund commits. App code was the same as release.

**Verdicts**

- **PASS:** observed working, with evidence.
- **BLOCKED:** cannot be run here; the reason is given.
- **NOT RUN:** possible in principle but not completed.
- **NOT CONFIRMED:** tried, and the result was not clear enough to call.

| Check | iOS | Android | Evidence / note |
|---|---|---|---|
| Install | PASS (iOS-Release) | PASS (Android-Release) | |
| Launch | PASS (iOS-Release) | PASS (Android-Release) | Android cold start about 5 s on an unloaded emulator. |
| Permissions | not separately checked | PASS (Android-Release) | INTERNET, VIBRATE, USE_BIOMETRIC and USE_FINGERPRINT, plus the app's own receiver permission. |
| Release config guard | PASS (iOS-JS) | PASS (Android-Release launches) | A localhost URL in a production bundle shows "App configuration error" (iOS-JS and unit tests). |
| Login | PASS (iOS-JS: operator, hotel, traveler) | PASS (Android-Debug: operator) | A release build can't log in until the production API exists. |
| Login with the server unreachable | PASS (iOS-JS) | PASS (Android-Release) | "Could not reach the Umrah Connect server. Check your connection and try again." The typed password appeared 0 times in logcat. |
| Session restore after relaunch | PASS (iOS-JS) | PASS (Android-Debug) | Force-stop and relaunch returned to the dashboard. |
| Dashboard figures from the API | PASS (iOS-JS, compared with the API) | PASS (Android-Debug, shown; not compared figure by figure) | |
| Navigation | PASS (iOS-JS) | Partial (Android-Debug) | Bookings and Visa open with real data. **NOT CONFIRMED:** my taps on the Groups and Finance tiles left the dashboard showing. They may have landed behind the tab bar, since I didn't scroll first. Retest on a device. |
| Deep links: cold start | PASS (iOS-Release) | PASS (Android-Release) | `umrahconnect://forgot-password` opens the reset screen from a closed app. |
| Deep links: warm | PASS (iOS-Release, an earlier build) | PASS (Android-Release) | |
| API connectivity / offline | PASS (iOS-JS) | Partial | Android: offline relaunch shows sign-in with no crash. **NOT CONFIRMED** for signed-in screens, because of the tile taps above. |
| Session renewal after token expiry | NOT RUN live (unit tests pass) | PASS (Android-Debug) | Past the 45 s lifetime the next screen loaded. The server showed 3 tokens in the family, 2 rotated, 1 live, from the app's client. No cookie path is involved. |
| Session expiration | PASS (unit tests) | PASS (Android-Debug) | After revoking on the server, the next request returned to sign-in with "Your session has expired. Please sign in again." |
| Sign in again after expiry | not separately checked | NOT CONFIRMED | The screen stayed on sign-in after one attempt, and the emulator stopped responding before I could read why. Retest on a device. |
| Background / foreground | NOT RUN | PASS (Android-Debug) | 55 s in the background with a 45 s token, then the dashboard returned. |
| Relaunch | PASS (iOS-JS, iOS-Release) | PASS (Android-Release, Android-Debug) | |
| Documents | PASS on iOS-JS, except the items below | NOT RUN | **Not exercised:** the iCloud Drive picker, a refusal clearing after documents change, read-only and submit-only document views, and any Android native picker. |
| Payments | Partial (iOS-JS) | NOT RUN | The app hands off to the website and claims no outcome. **Not exercised:** the real payment page opened from the app, and sign-in and `returnTo` on the website. |
| Profile | PASS (iOS-JS) | NOT RUN | |
| Forgot password | PASS (screen) | PASS (screen, Android-Release) | Submitting from the app wasn't exercised against a live mail driver. |
| Google sign-in | PASS (disabled and unknown states) | PASS (unknown state, Android-Release) | The real flow needs the owner's Google OAuth client. |
| Logout | PASS (iOS-JS) | NOT RUN | |
| Token clearing | PASS (code, unit tests, iOS-JS logout) | NOT RUN | The code is shared: tokens live only in SecureStore. |

## Changed after the runs above (2026-12-23), not yet run on a device or simulator

Checked by type check, lint, 154 unit tests and release JavaScript bundles for both platforms. "Browser" means the app's web export in Chromium against a local API.

| Check | Result so far | Look for on a device |
|---|---|---|
| Repeatable device tests (`apps/mobile/e2e`, `npm run e2e -- android` or `ios`) | Browser stand-in only. NOT RUN on an emulator, simulator or phone | All 28 flows pass on both platforms; record the build and the date here |
| Social "Following" and "Groups" | Browser: following feed, follow and unfollow, accept and decline an invitation, join. Leave NOT RUN | All of them, plus a full group |
| Report in a conversation | Browser: a message and a person, both stored by the API | Same |
| Sign-in refusals | Browser: a locked account shows its reason after the right password; a wrong password never does | Same |
| Google sign-in | Hidden on iOS (`GOOGLE_HIDDEN` in `lib/google.ts`), hint to set a password by email | Hint on iPhone, button unchanged on Android |
| Keyboard | NOT RUN | Every form, the comment box and the message box stay above the keyboard; Android sheets especially |
| Safe areas and status bar | NOT RUN | Tab bar with Android three-button navigation; readable status bar icons on green and white screens |
| Brand font | Browser only | Inter in body text |
| Reinstall on iPhone | NOT RUN | Delete the app while signed in, reinstall: it opens on sign-in |
| Numbers | Unit tests | Arabic digits in amount, date and count fields |
| New booking, invoice and recorded payment | Browser: package, traveler, booking, invoice, issue, payment, cancel | Same, with the keyboard open in each form |
| Trips, hotel stays, rooms, fleet, packages | Browser: a trip and a stay created. Editing vehicles, drivers, routes, hotels, rooms NOT RUN | Create and edit one of each |
| Pickers inside a form (package, traveler, vehicle) | Browser | A second sheet opens over the first and closes back to it, on iPhone and iPad especially |
| Marketplace listings, inquiries and quotes; group planning; connections; posts and comments | Type check, lint and screens opened | Create, edit and answer one of each |
| Traveler documents: add, open, replace, remove | Browser against the API: refused file types, a lost answer, a failed upload retried, a colleague without permission refused | Choose a PDF from Files and a photo, on iPhone while the form is open. Open it, replace it, remove it |
| Password change, email confirmation, sign out everywhere | Type check, lint | All three, with a real mailbox |
| No connection, server error, no data, slow answer | Browser: forced on every main screen | Airplane mode with a screen open: the strip "Could not refresh" appears and "Try again" clears it |
| Same form sent twice after a lost answer | Browser: one traveler and one payment stored | Same, with a weak connection |
| Session ends while in use | Browser: back to sign-in with the reason | Same |
| Tablet | Browser at 1024 px wide: centred column | iPad and an Android tablet, portrait and landscape |

**Not exercised on either platform:** My trips with real data; load-more; an expired visa; scheduling from an accepted hotel or visa offer; expired-link retry.

**Why Android stops here:** with other projects running on this Mac (load average 30 to 170, swap up to 24 GB), the emulator repeatedly stopped responding, and twice disk fell below 1 GB and it had to be shut down. The last attempt hung for over 11 minutes on `adb install`.

## To do by hand, after the device flows

Run the 28 flows first (`apps/mobile/e2e/README.md`): they cover the work of each role, the "are you sure" alerts, the refusals, staying signed in after a force stop and opening a record from Alerts. What follows needs a person, because it depends on the phone itself or on another app. Use the QA test accounts. Record PASS, FAIL or NOT RUN with the build, the device and the date. **None of these rows has been run yet.**

### Once per platform, any role

| Check | It passes when | iOS | Android |
|---|---|---|---|
| Keyboard | In the longest form, the comment box and the message box, the field you type in and the Save button stay visible | NOT RUN | NOT RUN |
| Form over a form | A picker opens over the form and closes back to it, also on an iPad or Android tablet (flow 16 checks that the typed text stays) | NOT RUN | NOT RUN |
| Edges of the screen | Nothing sits under the notch, the home bar or Android's three buttons; status bar icons are readable on green and on white | NOT RUN | NOT RUN |
| 10 minutes in the background | Still signed in, on the same screen | NOT RUN | NOT RUN |
| Reinstall while signed in | Opens on the sign-in screen | NOT RUN | NOT RUN |
| Airplane mode on an open screen | "Could not refresh" shows; "Try again" clears it once online | NOT RUN | NOT RUN |
| Weak connection on Save | One tap or five make one record | NOT RUN | NOT RUN |
| Links to the website | The browser opens; coming back finds the app where you left it | NOT RUN | NOT RUN |
| Largest system text size | Buttons and amounts are readable, nothing is cut off | NOT RUN | NOT RUN |
| Tablet, both ways up | Content stays centred, no sideways scrolling | NOT RUN | NOT RUN |
| Google button | Hidden on iPhone. On Android it shows only in a build with `EXPO_PUBLIC_GOOGLE_MOBILE_HANDOFF=enabled` | NOT RUN | NOT RUN |
| Load more | A list longer than one page loads the rest at its end, once each | NOT RUN | NOT RUN |

### By role

| Role | Check | It passes when | iOS | Android |
|---|---|---|---|---|
| Visa agency | Attach a PDF and a photo to an application from the phone's own picker (Files or iCloud; Files or Drive), then open them | The upload finishes and the file opens; cancelling the picker changes nothing | NOT RUN | NOT RUN |
| Agency staff | Passport scan of a traveler: add, open, replace, remove | The picker opens over the form and returns; the scan opens | NOT RUN | NOT RUN |
| Agency staff | Edit the same traveler on two devices | The second save is stopped with a message, not silently overwritten | NOT RUN | NOT RUN |
| Traveler | Open a trip invitation from a real email, then My trips | Dates, group and visa status show, and the invoices issued to this traveler with what is paid and due; no passport or medical details, no drafts | NOT RUN | NOT RUN |
| Traveler | On an invoice under My trips, tap the organizer's phone number and email address | The phone and mail apps open with them filled in; coming back finds the invoice | NOT RUN | NOT RUN |
| Traveler | Pay a booking | The website opens signed in or asks to sign in, then returns. BLOCKED for a real card until the payment keys exist | NOT RUN | NOT RUN |
| Everyone | Change the password, confirm an email address, sign out everywhere | All three work with a real mailbox | NOT RUN | NOT RUN |

## Left on the website on purpose

| Who | What |
|---|---|
| Everyone | Registering an organization and sending its verification papers |
| Travelers | Opening a trip invitation link (the email opens the website); a provider's public page |
| Organizations | Members and roles, budget plans, refunds and card payments, traveler access links, hotel contracts, Tasreeh permits, report export |
| Platform admins | All administration and moderation |

## Owner run on real devices (after the KVM API is live)

1. **Android:** install `umrah-connect-0.1.0-1-debugsigned.apk` with `adb install`. Then walk every row above with one operator, one hotel and one traveler account, starting with the NOT RUN and NOT CONFIRMED rows.
2. **iOS:** needs an Apple Developer account and signing. Then build with `eas build -p ios`, or archive in Xcode, and walk the same rows through TestFlight.
