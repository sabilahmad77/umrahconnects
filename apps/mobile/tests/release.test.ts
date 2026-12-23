import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { existsSync, readFileSync } from 'node:fs';
import { releaseProblem, resolveApiConfig } from '../lib/pure/config.ts';
import { elfAlignment, hasAddress, readEnv } from '../scripts/check-release.mjs';

const root = new URL('../', import.meta.url);
const read = (path: string) => readFileSync(new URL(path, root), 'utf8');
const { expo } = JSON.parse(read('app.json'));
const env = readEnv(read('.env.production'));

test('release builds get public https addresses by default', () => {
  assert.equal(releaseProblem(env.EXPO_PUBLIC_API_URL), null);
  assert.equal(releaseProblem(env.EXPO_PUBLIC_WEB_URL), null);
  const config = resolveApiConfig({ envUrl: env.EXPO_PUBLIC_API_URL, envWebUrl: env.EXPO_PUBLIC_WEB_URL, isDev: false });
  assert.deepEqual(config, { ok: true, apiUrl: env.EXPO_PUBLIC_API_URL, webUrl: env.EXPO_PUBLIC_WEB_URL, source: 'env' });
});

test('eas.json names the same addresses', () => {
  const { build } = JSON.parse(read('eas.json'));
  assert.deepEqual(build.production.env, env);
  assert.deepEqual(build.preview.env, env);
});

test('both stores get the same version and build number', () => {
  assert.match(expo.version, /^\d+\.\d+\.\d+$/);
  assert.equal(JSON.parse(read('package.json')).version, expo.version);
  assert.equal(expo.ios.buildNumber, String(expo.android.versionCode));
});

/** Width, height and colour type of a PNG (6 is RGB with transparency, 2 without). */
function png(path: string) {
  const file = readFileSync(new URL(path, root));
  return { width: file.readUInt32BE(16), height: file.readUInt32BE(20), colour: file[25] };
}

test('the icon is 1024 px without transparency, which the App Store requires', () => {
  assert.deepEqual(png(expo.icon), { width: 1024, height: 1024, colour: 2 });
  assert.deepEqual(png(expo.android.adaptiveIcon.foregroundImage), { width: 1024, height: 1024, colour: 6 });
});

test('the privacy manifest covers every required-reason API the native packages declare', () => {
  const require = createRequire(new URL('package.json', root));
  const declared = new Map<string, string[]>(
    expo.ios.privacyManifests.NSPrivacyAccessedAPITypes.map((t: { NSPrivacyAccessedAPIType: string; NSPrivacyAccessedAPITypeReasons: string[] }) =>
      [t.NSPrivacyAccessedAPIType, t.NSPrivacyAccessedAPITypeReasons]),
  );
  const fromExpo = createRequire(require.resolve('expo/package.json'));
  const files = [
    require.resolve('react-native/package.json').replace('package.json', 'React/Resources/PrivacyInfo.xcprivacy'),
    require.resolve('react-native/package.json').replace('package.json', 'third-party-podspecs/boost/PrivacyInfo.xcprivacy'),
    ...['@react-native-async-storage/async-storage', 'expo-constants', 'expo-system-ui'].map((n) =>
      require.resolve(`${n}/package.json`).replace('package.json', 'ios/PrivacyInfo.xcprivacy')),
    fromExpo.resolve('expo-file-system/package.json').replace('package.json', 'ios/PrivacyInfo.xcprivacy'),
  ];
  for (const file of files) {
    assert.ok(existsSync(file), file);
    const entries = readFileSync(file, 'utf8').matchAll(/<string>(NSPrivacyAccessedAPICategory\w+)<\/string>[\s\S]*?<array>([\s\S]*?)<\/array>/g);
    for (const [, category, reasons] of entries) {
      for (const [, reason] of reasons.matchAll(/<string>([\w.]+)<\/string>/g)) {
        assert.ok(declared.get(category)?.includes(reason), `${file}: ${category} ${reason}`);
      }
    }
  }
});

test('nothing in the app is declared as tracking', () => {
  const manifest = expo.ios.privacyManifests;
  assert.equal(manifest.NSPrivacyTracking, false);
  assert.ok(manifest.NSPrivacyCollectedDataTypes.every((t: { NSPrivacyCollectedDataTypeTracking: boolean }) => !t.NSPrivacyCollectedDataTypeTracking));
});

test('the Android plugin swaps the debug key for the upload key and stops an unsigned store bundle', async () => {
  const require = createRequire(import.meta.url);
  const plugin = require('../plugins/with-android-upload-signing.js');
  const template = `apply plugin: "com.android.application"
android {
    signingConfigs {
        debug {
            storeFile file('debug.keystore')
        }
    }
    buildTypes {
        debug {
            signingConfig signingConfigs.debug
        }
        release {
            // comment
            signingConfig signingConfigs.debug
        }
    }
}
`;
  const apply = async (contents: string) => {
    const config = plugin({ name: 'x', slug: 'x' });
    const result = await config.mods.android.appBuildGradle({ ...config, modRequest: {}, modResults: { language: 'groovy', contents } });
    return result.modResults.contents as string;
  };
  const once = await apply(template);
  assert.match(once, /debug \{\n {12}signingConfig signingConfigs\.debug/);
  assert.match(once, /release \{\n {12}\/\/ comment\n {12}signingConfig ucUploadStoreFile \? signingConfigs\.upload : signingConfigs\.debug/);
  assert.match(once, /throw new GradleException/);
  assert.equal(await apply(once), once, 'running prebuild twice changes nothing');
  await assert.rejects(apply('android {}\n'), /not found/);
});

test('the build check reads library alignment and the built-in address', () => {
  const elf = (align: number) => {
    const file = Buffer.alloc(64 + 56);
    file.writeUInt32BE(0x7f454c46, 0);
    file[4] = 2;
    file[5] = 1;
    file.writeBigUInt64LE(64n, 32);
    file.writeUInt16LE(56, 54);
    file.writeUInt16LE(1, 56);
    file.writeUInt32LE(1, 64);
    file.writeBigUInt64LE(BigInt(align), 64 + 48);
    return file;
  };
  assert.equal(elfAlignment(elf(4096)), 4096);
  assert.equal(elfAlignment(elf(16384)), 16384);
  assert.equal(elfAlignment(Buffer.from('text')), null);
  assert.equal(hasAddress(Buffer.from('..https://api.umrahconnect.io/api/v1..'), env.EXPO_PUBLIC_API_URL), true);
  assert.equal(hasAddress(Buffer.from('..http://localhost:4000/api/v1..'), env.EXPO_PUBLIC_API_URL), false);
});
