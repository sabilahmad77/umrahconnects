# Device tests

Twenty-eight flows that use the real app on an Android emulator or an iPhone simulator, against an API on the same computer. The flows are written once, in `flows/` and `steps/`. The player in `player/` runs them with tools a Mac that builds the app already has: `adb` for Android, and the XCUITest driver in `tools/mobile-device-runner` for iPhone. Nothing has to be downloaded.

The files follow the format of [Maestro](https://github.com/mobile-dev-inc/maestro) (open source, Apache 2.0, a separate program), so `--maestro` runs the same flows with it where it is installed.

**Status, 2026-12-23: NOT RUN on an emulator, a simulator or a phone.** Every flow passed in a browser against the app's web export with the player; flows 01 to 15 also with Maestro. That checks the steps, the ids and the API calls. It does not check anything native: keyboards, system alerts, sheets, the Back button, safe areas, or the two parts of the player that talk to a device (`player/android.mjs`, `player/ios.mjs` and `Driver.swift`).

```sh
cd apps/mobile
npm run e2e -- android             # every flow
npm run e2e -- ios --tags smoke    # the short set
npm run e2e -- ios --only 09       # flows with "09" in the file name
npm run e2e -- android --no-seed   # leave the test accounts as they are
npm run e2e -- ios --device <id>   # when more than one device is running
npm run e2e -- android --maestro   # with Maestro instead of the player
npm run e2e:check                  # checks the files only, no device needed
```

The report (`report.txt`) goes to `.project/local/e2e/<platform>-<run>/`, which git ignores. For each failure there is a screenshot and a text file with the steps taken and everything on the screen. Maestro writes `report.xml` (JUnit) instead.

A flow fails with "The app closed by itself" when the app stops, or stops and comes back, without the flow having restarted it. The player checks this whenever it reads the screen and once more at the end; Maestro does not.

## Before the first run

1. **Prepare the device tools.** Android: start one emulator; `adb` is found through `ANDROID_HOME` or in the usual SDK folder. iPhone: start one simulator and build the driver as in `tools/mobile-device-runner/README.md`, again after every change to `Driver.swift`. The command starts the driver by itself.
2. **Start the API** with Postgres and Redis, as in `docs/control-tower/LOCAL_TEST_GUIDE.md`. Set `THROTTLE_DISABLED=true` if sign-ins start to be refused with "too many attempts": a full run signs in about 60 times.
3. **Check the database.** The command first runs `platform/api/prisma/scripts/seed-qa-identities.ts`, which resets the test accounts' passwords. It refuses a production or remote database, and a database named exactly `umrah_connects` unless `QA_SEED_ALLOW_DATABASE=umrah_connects` is set. It needs a `DATABASE_URL` for the same database as the API, with the owner's login, not the API's restricted one. The passwords land in `.project/local/qa-credentials.json`; never commit that file. It then runs `platform/api/prisma/scripts/link-qa-traveler.ts`, which links the first test traveler to their record at the test operator, because the flows cannot read the emailed invitation; flow 28 needs that link. With `--no-seed`, neither runs.
4. **Install the app** on the device. The API address is fixed when the app is built: `EXPO_PUBLIC_API_URL=http://10.0.2.2:4000/api/v1` for the Android emulator, `http://localhost:4000/api/v1` for the iPhone simulator. Use a build that includes its own JavaScript, not one that waits for a development server.
5. **iPhone simulator:** turn off Settings, General, AutoFill & Passwords, "AutoFill Passwords and Passkeys". Otherwise the "strong password" panel can cover the sign-up form. Hiding the software keyboard is not needed.

With `--maestro` only: install Maestro 2.14.0 and Java 17 or newer from [the release page](https://github.com/mobile-dev-inc/maestro/releases/tag/cli-2.14.0) and put its `bin` folder on `PATH`. If anything asks you to sign in or accept an agreement, stop: none of this needs it.

A fresh start on the iPhone simulator resets that simulator's whole Keychain, so use a simulator kept for testing.

## The flows

| File | What it does | Tags |
|---|---|---|
| 01 | Signs in as each role and checks its menu | smoke, sign-in |
| 02 | A wrong password is refused; sign out ends the session, also after a restart | smoke, sign-in |
| 03 | Package: create, edit | records |
| 04 | Traveler: create, edit | records |
| 05 | Trip group: create, edit | records |
| 06 | Hotel, room type, room and hotel booking: create, edit | records |
| 07 | Vehicle, driver, route and trip: create, edit | records |
| 08 | Visa application; service request: create, move on | records |
| 09 | Booking, invoice, issue, part payment | smoke, money |
| 10 | Draft invoice: create, edit, cancel | money |
| 11 | Marketplace request: create, open, close | records |
| 12 | Marketplace listing: create, edit | records |
| 13 | Two travelers message; one reports and blocks, then unblocks | smoke, safety |
| 14 | Post and comment: create, edit, report, block, delete | smoke, safety |
| 15 | Sign up, then delete the account; signing in again is refused | smoke, account |
| 16 | Transport offer: accepting asks first and names the seller, price and dates; the trip form refuses too many passengers and keeps what was typed under a picker; the traveler is told and opens the request from Alerts | smoke, market |
| 17 | A driver with an expired license shows as expired and is refused for a trip | records |
| 18 | Hotel stay: confirm, no check-in without a room, check in, check out, complete | records |
| 19 | Listing: a price of zero refused, question and answer, booking, completion, rating | smoke, market |
| 20 | A company asks for a quote, gets one price and accepts it | market |
| 21 | Visa application: every step, a rejection with a reason, a new one approved | records |
| 22 | Service request: assign, note, escalate, resolve, close, reopen with a reason | records |
| 23 | Traveler refused: a passport already used, a birth date in the future | records |
| 24 | Trip group: poll, invitation, note, link, incident; a member accepts, votes and leaves; a group with an incident report is kept, another is deleted | records |
| 25 | Two travelers connect, one follows the other; both last after a restart | social |
| 26 | Invoice: more than is owed is refused; voiding asks first and leaves nothing outstanding | money |
| 27 | Menus of the platform admin, finance and hotel roles; the hotel's reports | sign-in |
| 28 | Traveler's invoice: the operator chooses which of two travelers it is for, issues it and records a part payment; that traveler reads it under My trips, can change nothing, and opens it again from the notification | smoke, money |

Each run gives its records a new name, so runs do not disturb each other and nothing has to be cleaned up.

## Changing a screen or a flow

- Elements are found by `testID`. Ids are built from the visible label with `testId()` in `lib/pure/test-id.ts`: the field "Star rating" is `field-star-rating`, the row "Packages" is `row-packages`. Changing a label changes its id, so search `e2e/` for the old one.
- `steps/` holds the shared parts: `sign-in`, `open-row` (restarts the app and opens a row of the Profile tab, so a flow never depends on the Back button), `fill`, `pick`, `save`, `refused` (submits a form that must stay open and say why), `find-and-open`, `answer` (alerts).
- An iPhone reads a tappable card or row as one element with all its words, so look for a word in it with `.*word.*`. An `accessibilityLabel` on such a card replaces everything in it, for the tests and for VoiceOver: leave it out unless it says all that matters.
- Filter chips use the same words as status badges ("Confirmed", "Checked in"). On a list, wait for the next button instead of the status word.
- Write numbers and dates in quotes, or YAML changes them. The player reads only plain and "double quoted" text, nested maps and lists; `npm run e2e:check` refuses the rest.
- Do not use `maestro cloud`, `maestro login`, `maestro record` or `--analyze`. They send screens to a hosted service. `run.mjs` already turns off usage statistics.
