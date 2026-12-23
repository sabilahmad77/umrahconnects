import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { COMPANY, PRODUCT_OF } from '../lib/pure/company.ts';

test('the app and the website name the same company', () => {
  const web = readFileSync(new URL('../../web/lib/company.ts', import.meta.url), 'utf8');
  for (const value of Object.values(COMPANY)) assert.ok(web.includes(`'${value}'`), value);
  assert.equal(PRODUCT_OF, `A product of ${COMPANY.legalName}`);
});
