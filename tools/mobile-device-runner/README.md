# Mobile device runner

Two small step runners used to test the debug app on an Android emulator and an iOS simulator, with no
extra tools: `adb`/`uiautomator` on Android, one long-running XCUITest on iOS. Test use only; nothing here ships.

Every argument is one step, run in order; the first miss prints the screen, saves a screenshot and stops.

    android.py tap:"Add hotel" fill:"Hotel name=Test hotel" tap:Save wait:3 dump shot:hotel
    ios.sh start && ios.sh open:umrahconnect://pilgrims wait:3 tap:"Add pilgrim" dump

| Step | Does |
|---|---|
| `tap:TEXT`, `tapc:TEXT` (iOS) / `tap~TEXT` (Android), `at:x,y` | Tap an exact label, a partial label, a point |
| `fill:LABEL=VALUE` | Find the field, clear it, type. iOS prints `KEYBOARD COVERS` if the field ends up behind the keyboard |
| `pw` | Type `DEMO_PASSWORD` from `platform/api/.env` |
| `see:TEXT`, `no:TEXT`, `dump`, `shot:NAME` | Check, list or photograph the screen |
| `open:URL`, `back`, `hide`, `down`, `up`, `wait:S` | Deep link, Back, hide the keyboard, scroll, wait |

Labels are matched on the accessibility label, so test ids are not needed.

iOS also has `tree` (every element with its test id, as JSON), `size`, `erase:N` and `swipe:x1,y1,x2,y2`. The repeatable
flows in `apps/mobile/e2e` use them: `npm run e2e -- ios` needs the setup below, `npm run e2e -- android` needs only `adb`.
Once the iOS driver has started the app, a step fails if the app has closed by itself, until `launch` starts it again (also
needed after installing a new build).
Build the iOS driver again after `Driver.swift` changes.

## Setup

Copy the folder to `.local/` at the repository root (keep `.local/` out of git): `android.py`, `ios.sh`,
`ios/` as `.local/iosdrv/`, plus empty `.local/shots` and `.local/logs`. In `iosdrv/Tests/Driver.swift` replace
`__DIR__` with the full path of `.local`. Then in `.local/iosdrv`:

    ruby gen.rb    # needs the xcodeproj gem that comes with CocoaPods
    xcodebuild build-for-testing -project Drv.xcodeproj -scheme Drv -destination "id=$UDID" -derivedDataPath dd

The simulator app must be signed (`CODE_SIGN_IDENTITY=-` is enough). With `CODE_SIGNING_ALLOWED=NO` the
Keychain refuses writes and sign-in fails with "Something went wrong".
