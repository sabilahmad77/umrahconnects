/** Messages, page titles, links and button names a person reads or hears. */
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { AxiosError } from 'axios';
import { describe, expect, it } from 'vitest';
import { SERVER_TOO_SLOW, SERVER_UNREACHABLE, apiErrorMessage } from '../lib/api-error';

const WEB = join(__dirname, '..');
const files = ['app', 'components'].flatMap((dir) =>
  readdirSync(join(WEB, dir), { recursive: true })
    .map((name) => `${dir}/${String(name)}`)
    .filter((name) => name.endsWith('.tsx'))
    .map((file) => ({ file, text: readFileSync(join(WEB, file), 'utf8') })),
);

const answered = (status: number, data: unknown) =>
  new AxiosError(`Request failed with status code ${status}`, 'ERR_BAD_RESPONSE', undefined, {}, { status, data } as never);

describe('apiErrorMessage never shows the HTTP client’s own text', () => {
  it('explains a lost connection and a timeout', () => {
    expect(apiErrorMessage(new AxiosError('Network Error', 'ERR_NETWORK'), 'x')).toBe(SERVER_UNREACHABLE);
    expect(apiErrorMessage(new AxiosError('timeout of 15000ms exceeded', 'ECONNABORTED'), 'x')).toBe(SERVER_TOO_SLOW);
  });

  it('uses the action’s own message when the answer is unreadable or an internal error', () => {
    expect(apiErrorMessage(answered(502, '<html>Bad gateway</html>'), 'The offer could not be accepted.')).toBe('The offer could not be accepted.');
    expect(apiErrorMessage(answered(500, { error: { code: 'INTERNAL_ERROR', message: 'Internal server error' } }), 'Not saved.')).toBe('Not saved.');
  });

  it('keeps what the server or the page said on purpose', () => {
    expect(apiErrorMessage(answered(409, { error: { code: 'CONFLICT', message: 'That room is taken.' } }), 'x')).toBe('That room is taken.');
    expect(apiErrorMessage(answered(400, { error: { message: ['name is required', 'date is required'] } }), 'x')).toBe('Name is required. date is required.');
    expect(apiErrorMessage(new Error('Choose a reason.'), 'x')).toBe('Choose a reason.');
  });

  it('no action falls back to a bare “Failed”', () => {
    expect(files.filter(({ text }) => /apiErrorMessage\(\w+, 'Failed'\)/.test(text)).map(({ file }) => file)).toEqual([]);
  });
});

describe('page titles', () => {
  const pages = files.filter(({ file }) => file.endsWith('/page.tsx') && file !== 'app/page.tsx');

  it('every page names itself in the browser tab', () => {
    const untitled = pages.filter(({ file, text }) => {
      if (/export (const metadata|async function generateMetadata|function generateMetadata)/.test(text)) return false;
      for (let dir = file.slice(0, file.lastIndexOf('/')); dir !== 'app'; dir = dir.slice(0, dir.lastIndexOf('/'))) {
        const layout = join(WEB, dir, 'layout.tsx');
        if (existsSync(layout) && readFileSync(layout, 'utf8').includes('export const metadata')) return false;
      }
      return true;
    });
    expect(untitled.map(({ file }) => file)).toEqual([]);
  });

  it('a titled layout keeps the site name on the titled pages below it', () => {
    const dropped = files.filter(({ file, text }) => {
      if (!file.endsWith('/layout.tsx') || file === 'app/layout.tsx' || !/metadata = \{ title: '/.test(text)) return false;
      const dir = file.slice(0, file.lastIndexOf('/') + 1);
      return pages.some((page) => page.file.startsWith(dir) && /export (const metadata|async function generateMetadata|function generateMetadata)/.test(page.text));
    });
    expect(dropped.map(({ file }) => file)).toEqual([]);
  });

  it('no title repeats the site name the root layout already adds', () => {
    expect(files.filter(({ file, text }) => file !== 'app/layout.tsx' && /metadata = \{ title: '[^']*[—|] Umrah Connect'/.test(text)).map(({ file }) => file)).toEqual([]);
  });
});

describe('links and names', () => {
  it('no static link points at a page that does not exist', () => {
    const routes = new Set(
      files.filter(({ file }) => /(^|\/)page\.tsx$/.test(file)).map(({ file }) => file.replace(/^app/, '').replace(/\/page\.tsx$/, '').replace(/\/\([^)]+\)/g, '') || '/'),
    );
    const dynamic = [...routes].filter((route) => route.includes('[')).map((route) => new RegExp(`^${route.replace(/\[[^\]]+\]/g, '[^/]+')}$`));
    const broken = files.flatMap(({ file, text }) =>
      [...text.matchAll(/href="(\/[^"?#]*)[^"]*"/g)]
        .map((match) => match[1].replace(/(.)\/$/, '$1'))
        .filter((href) => !routes.has(href) && !dynamic.some((route) => route.test(href)) && !existsSync(join(WEB, 'public', href)))
        .map((href) => `${file} → ${href}`),
    );
    expect(broken).toEqual([]);
  });

  it('the account button and the sign-up choices are named by the words on them (WCAG 2.5.3)', () => {
    const text = (name: string) => files.find(({ file }) => file === name)!.text;
    expect(text('components/layout/header.tsx')).not.toContain('aria-label="Account menu"');
    expect(text('app/signup/page.tsx')).not.toContain('aria-label={label}');
  });
});

it('a country name typed into a 2-letter field is refused, not cut to another country', () => {
  // "Pakistan" cut to two letters is Panama, and "Indonesia" is India.
  expect(files.filter(({ text }) => /maxLength=\{[23]\}/.test(text)).map(({ file }) => file)).toEqual([]);
});
