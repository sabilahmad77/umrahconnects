#!/usr/bin/env node
// Checks a finished store build before it is uploaded:
//   npm run release:check -- path/to/app-release.aab
//   npm run release:check -- path/to/UmrahConnect.xcarchive   (on a Mac)
// It only reads the file. Exit code 1 means: do not upload it.
import { Buffer } from 'node:buffer';
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const PAGE_16K = 16384;

/** The addresses in a dotenv file, without comments. */
export function readEnv(text) {
  return Object.fromEntries(
    text.split('\n').map((line) => /^([A-Z0-9_]+)=(.*)$/.exec(line.trim())).filter(Boolean).map((m) => [m[1], m[2]]),
  );
}

/** The smallest alignment of the loadable segments of a 64-bit little-endian ELF library, or null when it is not one. */
export function elfAlignment(file) {
  if (file.length < 64 || file.readUInt32BE(0) !== 0x7f454c46 || file[4] !== 2 || file[5] !== 1) return null;
  const start = Number(file.readBigUInt64LE(32));
  const size = file.readUInt16LE(54);
  const count = file.readUInt16LE(56);
  let smallest = null;
  for (let i = 0; i < count; i += 1) {
    const at = start + i * size;
    if (file.readUInt32LE(at) !== 1) continue; // PT_LOAD
    const align = Number(file.readBigUInt64LE(at + 48));
    if (smallest === null || align < smallest) smallest = align;
  }
  return smallest;
}

/** Whether the app's JavaScript was built with this API address. */
export function hasAddress(bundle, url) {
  return bundle.includes(Buffer.from(url, 'latin1'));
}

function run(command, args) {
  return execFileSync(command, args, { maxBuffer: 512 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] });
}

function checkAndroid(file, apiUrl) {
  const names = run('unzip', ['-Z1', file]).toString().split('\n');
  const entry = (name) => run('unzip', ['-p', file, name]);
  const script = 'base/assets/index.android.bundle';
  const certificate = run('keytool', ['-J-Duser.language=en', '-printcert', '-jarfile', file]).toString();
  const libraries = names.filter((n) => /^base\/lib\/(arm64-v8a|x86_64)\/.*\.so$/.test(n));
  const small = libraries.filter((n) => (elfAlignment(entry(n)) ?? 0) < PAGE_16K);
  return [
    [`The app talks to ${apiUrl}`, names.includes(script) && hasAddress(entry(script), apiUrl)],
    ['Signed with the upload key, not the debug key', certificate.includes('Owner:') && !certificate.includes('CN=Android Debug')],
    [
      `64-bit libraries support 16 KB memory pages (${libraries.length} checked)${small.length ? `: ${small.join(', ')}` : ''}`,
      libraries.length > 0 && small.length === 0,
    ],
  ];
}

function checkIphone(archive, apiUrl, expo) {
  const apps = path.join(archive, 'Products', 'Applications');
  const app = path.join(apps, readdirSync(apps).find((n) => n.endsWith('.app')) ?? '');
  const info = JSON.parse(run('plutil', ['-convert', 'json', '-o', '-', path.join(app, 'Info.plist')]).toString());
  return [
    [`The app talks to ${apiUrl}`, hasAddress(readFileSync(path.join(app, 'main.jsbundle')), apiUrl)],
    [`Bundle id is ${expo.ios.bundleIdentifier}`, info.CFBundleIdentifier === expo.ios.bundleIdentifier],
    [
      `Version is ${expo.version} (${expo.ios.buildNumber})`,
      info.CFBundleShortVersionString === expo.version && info.CFBundleVersion === expo.ios.buildNumber,
    ],
    [`Built for iPhone with the iOS 26 SDK or later (found ${info.DTSDKName})`, Number(/^iphoneos(\d+)/.exec(info.DTSDKName ?? '')?.[1] ?? 0) >= 26],
    ['The privacy manifest is inside', existsSync(path.join(app, 'PrivacyInfo.xcprivacy'))],
  ];
}

function main(file) {
  if (!file || !existsSync(file)) {
    console.error('Usage: npm run release:check -- <app-release.aab | UmrahConnect.xcarchive>');
    return 1;
  }
  const { EXPO_PUBLIC_API_URL: apiUrl } = readEnv(readFileSync(path.join(ROOT, '.env.production'), 'utf8'));
  const { expo } = JSON.parse(readFileSync(path.join(ROOT, 'app.json'), 'utf8'));
  const target = path.resolve(file);
  const results = target.endsWith('.aab') ? checkAndroid(target, apiUrl) : checkIphone(target, apiUrl, expo);
  for (const [label, ok] of results) console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}`);
  return results.every(([, ok]) => ok) ? 0 : 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main(process.argv[2]);
}
