import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEV_DEFAULT_API_URL, resolveApiConfig } from '../lib/pure/config.ts';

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
