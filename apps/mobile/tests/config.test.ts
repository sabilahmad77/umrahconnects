import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEV_DEFAULT_API_URL, resolveApiConfig, resolveServerLink, resolveWebOrigin } from '../lib/pure/config.ts';

test('dev without a URL uses the local API', () => {
  assert.deepEqual(resolveApiConfig({ isDev: true }), { ok: true, apiUrl: DEV_DEFAULT_API_URL, webUrl: null, source: 'dev-default' });
});

test('release without a URL fails loudly', () => {
  const c = resolveApiConfig({ isDev: false });
  assert.equal(c.ok, false);
});

for (const url of [
  'http://localhost:4000/api/v1', 'https://localhost/api/v1', 'https://127.0.0.1/api/v1', 'https://10.0.2.2/api/v1',
  'https://printing-knowledgestorm-belt-galaxy.trycloudflare.com/api/v1', 'https://abcd.ngrok-free.app/api/v1', 'https://x.ngrok.io/api/v1',
  'http://api.umrahconnect.com/api/v1', 'not a url',
]) {
  test(`release rejects ${url}`, () => {
    const c = resolveApiConfig({ envUrl: url, isDev: false });
    assert.equal(c.ok, false, url);
  });
}

test('release accepts an https production URL and trims trailing slashes', () => {
  assert.deepEqual(resolveApiConfig({ envUrl: 'https://api.umrahconnect.com/api/v1/', isDev: false }), {
    ok: true, apiUrl: 'https://api.umrahconnect.com/api/v1', webUrl: null, source: 'env',
  });
});

test('env wins over app.json extra; extra is used when env is empty', () => {
  const a = resolveApiConfig({ envUrl: 'https://a.example.com/api/v1', extraUrl: 'https://b.example.com/api/v1', isDev: false });
  assert.equal(a.ok && a.apiUrl, 'https://a.example.com/api/v1');
  const b = resolveApiConfig({ envUrl: '  ', extraUrl: 'https://b.example.com/api/v1', isDev: false });
  assert.equal(b.ok && b.source, 'extra');
});

test('dev may use localhost; a local web URL is dropped in release', () => {
  assert.equal(resolveApiConfig({ envUrl: 'http://localhost:4000/api/v1', isDev: true }).ok, true);
  const c = resolveApiConfig({ envUrl: 'https://api.example.com/api/v1', envWebUrl: 'http://localhost:3000', isDev: false });
  assert.equal(c.ok && c.webUrl, null);
});

test('the web origin is validated on its own and never falls back', () => {
  assert.equal(resolveWebOrigin({ isDev: false }).ok, false);
  assert.equal(resolveWebOrigin({ isDev: true }).ok, false);
  const prod = resolveWebOrigin({ envWebUrl: 'https://umrahconnect.io/', isDev: false });
  assert.deepEqual(prod, { ok: true, webUrl: 'https://umrahconnect.io' });
  const fromExtra = resolveWebOrigin({ envWebUrl: ' ', extraWebUrl: 'https://umrahconnect.io', isDev: false });
  assert.equal(fromExtra.ok, true);
});

for (const url of [
  'http://umrahconnect.io', 'https://localhost:3000', 'http://localhost:3210', 'https://127.0.0.1', 'https://10.0.2.2',
  'https://abc.trycloudflare.com', 'https://x.ngrok-free.app', 'https://x.loca.lt', 'https://app.local',
]) {
  test(`release rejects the web origin ${url}`, () => {
    assert.equal(resolveWebOrigin({ envWebUrl: url, isDev: false }).ok, false);
  });
}

for (const url of ['umrahconnect.io', 'ftp://umrahconnect.io', 'https://umrahconnect.io/my-bookings', 'https://umrahconnect.io?x=1', 'https://user@umrahconnect.io', 'javascript:alert(1)']) {
  test(`${url} is not an origin, in dev either`, () => {
    assert.equal(resolveWebOrigin({ envWebUrl: url, isDev: true }).ok, false);
    assert.equal(resolveApiConfig({ envUrl: 'http://localhost:4100/api/v1', envWebUrl: url, isDev: true }).ok, true);
  });
}

test('dev may open a local website; the API config carries the validated origin', () => {
  const c = resolveApiConfig({ envUrl: 'http://localhost:4100/api/v1', envWebUrl: 'http://localhost:3210', isDev: true });
  assert.equal(c.ok && c.webUrl, 'http://localhost:3210');
});

test('signed links: the web rewrite maps to this API; object storage URLs pass through', () => {
  const dev = { apiUrl: 'http://localhost:4100/api/v1', isDev: true };
  const prod = { apiUrl: 'https://api.umrahconnect.io/api/v1', isDev: false };
  assert.equal(resolveServerLink('/proxy-api/documents/signed/abc', dev), 'http://localhost:4100/api/v1/documents/signed/abc');
  assert.equal(resolveServerLink('/proxy-api/documents/signed/abc', prod), 'https://api.umrahconnect.io/api/v1/documents/signed/abc');
  const presigned = 'https://bucket.r2.cloudflarestorage.com/visa/a.pdf?X-Amz-Signature=1';
  assert.equal(resolveServerLink(presigned, prod), presigned);
  assert.equal(resolveServerLink('https://umrahconnect.io/proxy-api/documents/signed/abc', prod), 'https://umrahconnect.io/proxy-api/documents/signed/abc');
});

test('signed links: anything else is refused rather than guessed at', () => {
  const prod = { apiUrl: 'https://api.umrahconnect.io/api/v1', isDev: false };
  for (const bad of [undefined, null, 42, '', '/uploads/a.pdf', 'file:///etc/passwd', 'javascript:alert(1)', 'private:visa/a.pdf', 'http://bucket.example.com/a.pdf', 'https://localhost/a.pdf', 'https://x.ngrok.io/a.pdf', 'https://user@evil.example.com/a', 'https://a.example.com/b c']) {
    assert.equal(resolveServerLink(bad, prod), null, String(bad));
  }
});

test('every package in the app gets the React that the app declares', async () => {
  const { createRequire } = await import('node:module');
  const path = await import('node:path');
  const require = createRequire(import.meta.url);
  const root = path.resolve(import.meta.dirname, '..');
  const { resolver } = require('../metro.config.js');
  // Stands in for Metro: it finds a module from the file that asks for it.
  const context = {
    originModulePath: path.join(root, 'node_modules/@expo-google-fonts/manrope/useFonts.js'),
    resolveRequest: (from: { originModulePath: string }, name: string) => ({ from: from.originModulePath, name }),
  };
  const own = path.join(root, 'package.json');
  for (const name of ['react', 'react/jsx-runtime', 'react-dom']) assert.equal(resolver.resolveRequest(context, name, 'android').from, own, name);
  for (const name of ['react-native', 'expo-font', './react']) assert.equal(resolver.resolveRequest(context, name, 'android').from, context.originModulePath, name);
});
