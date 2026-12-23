# Mobile store release

How to build the signed Android bundle and the iPhone archive on our own Mac, without an Expo account. Checked 2026-12-23 against Expo SDK 54 and React Native 0.81.5. The texts, privacy answers and pictures for the store pages are in the [listing pack](https://claude.ai/artifact/GBtVik2FMMrgk2i2msnceS).

**Not run yet:** no signed bundle and no archive has been made with these commands. The generated Android and iOS projects, the JavaScript bundles and the checks marked below were run on Linux, which has no Android SDK and no Xcode.

## What the build contains

| Item | Value |
|---|---|
| Name | Umrah Connect |
| Package and bundle id | `com.umrahconnects.mobile`. It can't be changed after the first upload |
| Version, build number | 1.0.0, 1 |
| Android | minimum 7.0 (API 24), target and compile API 36 |
| iPhone and iPad | minimum iOS 15.1, iPad supported |
| Android permissions | `INTERNET`, plus the app's own internal receiver permission. Vibration, fingerprint, storage and overlay permissions that libraries ask for are removed |
| iPhone permission prompts | None. Files are chosen in the system picker, which needs no permission |
| Production addresses | `.env.production`: `https://api.umrahconnect.io/api/v1` and `https://umrahconnect.io` |
| Links into the app | `umrahconnect://` only. Website links open the website, see below |

## Store requirements

| Requirement | Source | This app |
|---|---|---|
| New Android apps and updates target API 36 since 31 August 2026 | [Android Developers](https://developer.android.com/google/play/requirements/target-sdk) | Meets it (36) |
| 64-bit libraries support 16 KB memory pages. From 1 February 2027 updates without it can't be released | [Android Developers](https://developer.android.com/guide/practices/page-sizes) | The libraries ask for it when they compile. `release:check` tests the finished bundle |
| Upload key is RSA, 2048 bits or more | [Play Console Help](https://support.google.com/googleplay/android-developer/answer/9842756?hl=en) | Command below makes 4096 |
| Built with Xcode 26 or later and the iOS 26 SDK since 28 April 2026 | [Apple](https://developer.apple.com/news/upcoming-requirements/?id=04282026a) | The Mac used Xcode 27.2 for the last test build |
| Minimum iOS 13 since 9 September 2026 | [Apple](https://developer.apple.com/news/upcoming-requirements/?id=04282026a) | Meets it (15.1) |
| From April 2027: iOS 27 SDK, minimum iOS 15 | [Apple](https://developer.apple.com/ios/submit/) | Meets both with Xcode 27 |
| Approved reasons for listed APIs, including those used by libraries | [Apple](https://developer.apple.com/news/upcoming-requirements/?id=04282026a), [Expo](https://docs.expo.dev/guides/apple-privacy/) | In `app.json` under `ios.privacyManifests`. A test compares it with the libraries |

## Before every upload

1. Raise `android.versionCode` and `ios.buildNumber` in `app.json` together. A store never accepts the same number twice. Change `version` in `app.json` and `package.json` when users should see a new version.
2. Make sure the production API answers. The app refuses local and plain `http` addresses in a release build and shows an error screen instead.
3. Use a separate checkout for release builds: `prebuild --clean` deletes the `android` and `ios` folders and makes them again.
4. Remove `.env.local` and `.env.production.local` from that checkout. They win over `.env.production`.

```sh
pnpm install --frozen-lockfile
cd apps/mobile
npm test
```

## Android bundle

**Owner's key, once.** Run this yourself and keep the file and both passwords in a password manager, never in the repository or in a chat. It asks for the passwords.

```sh
mkdir -p ~/keys
keytool -genkeypair -v -keystore ~/keys/umrah-upload.jks -alias umrah-upload -keyalg RSA -keysize 4096 -validity 10000
```

Then add four lines to `~/.gradle/gradle.properties` on the Mac (full path, no `~`):

```properties
UMRAH_UPLOAD_STORE_FILE=/Users/<you>/keys/umrah-upload.jks
UMRAH_UPLOAD_STORE_PASSWORD=<password>
UMRAH_UPLOAD_KEY_ALIAS=umrah-upload
UMRAH_UPLOAD_KEY_PASSWORD=<password>
```

**Build and check:**

```sh
npx expo prebuild --platform android --clean
(cd android && ./gradlew app:bundleRelease)
npm run release:check -- android/app/build/outputs/bundle/release/app-release.aab
```

`bundleRelease` stops with a message when the key is missing. `./gradlew app:assembleRelease` still makes a test APK without it, signed with the public debug key, for our own devices only.

**Owner's account and agreement.** Upload the `.aab` in Play Console under Testing, Internal testing. This needs the developer account, its Developer Distribution Agreement, and Play App Signing, whose terms Google shows on the first upload. If the upload key is lost, [Google can reset it](https://support.google.com/googleplay/android-developer/answer/9842756?hl=en).

## iPhone archive

**Owner's account and agreement, once.** Join the Apple Developer Program, accept its licence agreement, and sign in under Xcode, Settings, Accounts. Create the app in App Store Connect with the bundle id above. The team id is on the membership page.

**Check that it compiles, no account needed:**

```sh
npx expo prebuild --platform ios --clean
xcodebuild -workspace ios/UmrahConnect.xcworkspace -scheme UmrahConnect -configuration Release \
  -destination 'generic/platform=iOS' -archivePath build/UmrahConnect-unsigned.xcarchive \
  CODE_SIGNING_ALLOWED=NO archive
npm run release:check -- build/UmrahConnect-unsigned.xcarchive
```

**Signed archive, needs the owner's team id:**

```sh
xcodebuild -workspace ios/UmrahConnect.xcworkspace -scheme UmrahConnect -configuration Release \
  -destination 'generic/platform=iOS' -archivePath build/UmrahConnect.xcarchive \
  DEVELOPMENT_TEAM=<team id> CODE_SIGN_STYLE=Automatic -allowProvisioningUpdates archive
npm run release:check -- build/UmrahConnect.xcarchive
xcodebuild -exportArchive -archivePath build/UmrahConnect.xcarchive -exportPath build/ipa \
  -exportOptionsPlist release/ExportOptions.plist -allowProvisioningUpdates
```

`-allowProvisioningUpdates` lets Xcode create the certificate and profile in the owner's team. Upload `build/ipa/*.ipa` with Apple's Transporter app, then test it in TestFlight before review.

`prebuild` also installs the CocoaPods. If it says it skipped them, run `(cd ios && pod install)`.

## Left open on purpose

- **Encryption question (owner).** App Store Connect asks it at each upload. In the code we found only HTTPS and the system keychain, and [Apple says](https://developer.apple.com/documentation/security/complying-with-encryption-export-regulations) encryption built into the operating system is typically exempt. It is a legal declaration under US export law, so the owner answers it. After that, `ios.config.usesNonExemptEncryption: false` in `app.json` stops the question.
- **Website links that open the app.** They need two files on the website, one with the Apple team id and one with the fingerprint of the key Google signs with. Neither exists yet. Until then links open the website, which works.
- **Google sign-in.** Hidden on iPhone until Sign in with Apple exists (`lib/google.ts`). On Android it appears only when the server offers it and the build has `EXPO_PUBLIC_GOOGLE_MOBILE_HANDOFF=enabled`; `.env.production` does not set it because real Google sign-in is untested.
- **Placeholder photos.** Category pictures load from `images.unsplash.com`, so that company sees the phone's internet address. Replace them with our own pictures before launch, or mention it in the privacy policy.
