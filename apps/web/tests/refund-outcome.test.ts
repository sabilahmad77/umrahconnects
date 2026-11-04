import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { writeOutcomeUnknown } from '../lib/api-error';

const root = join(__dirname, '..');
const source = (file: string) => readFileSync(join(root, file), 'utf8');

describe('a refund whose answer never arrived', () => {
  it('counts only a missing or non-API answer as unknown', () => {
    expect(writeOutcomeUnknown(new Error('Network Error'))).toBe(true);
    expect(writeOutcomeUnknown({ code: 'ECONNABORTED', message: 'timeout of 30000ms exceeded' })).toBe(true);
    expect(writeOutcomeUnknown({ response: { status: 504, data: '<html>Gateway Timeout</html>' } })).toBe(true);
    expect(writeOutcomeUnknown({ response: { status: 500, data: { error: { code: 'INTERNAL_ERROR' } } } })).toBe(true);
    expect(writeOutcomeUnknown({ response: { status: 409, data: { error: { code: 'IDEMPOTENT_REQUEST_IN_PROGRESS' } } } })).toBe(true);

    expect(writeOutcomeUnknown({ response: { status: 400, data: { error: { code: 'BAD_REQUEST' } } } })).toBe(false);
    expect(writeOutcomeUnknown({ response: { status: 403, data: { error: { code: 'FORBIDDEN' } } } })).toBe(false);
    expect(writeOutcomeUnknown({ response: { status: 502, data: { error: { code: 'PROVIDER_ERROR' } } } })).toBe(false);
  });

  it('the shared client keeps a key the caller supplies', () => {
    expect(source('lib/api.ts')).toMatch(/typeof supplied === 'string' \? supplied : idempotencyKeyFor/);
  });

  it('the dialog holds one key until a definite answer and locks the fields meanwhile', () => {
    const dialog = source('components/finance/refund-dialog.tsx');
    expect(dialog).toMatch(/attemptKey\.current \?\?= idempotencyKeyFor/);
    expect(dialog).toMatch(/if \(writeOutcomeUnknown\(e\)\) \{[\s\S]*?return;\s*\}\s*attemptKey\.current = undefined;/);
    expect(dialog.match(/disabled=\{outcomeUnknown\}/g)).toHaveLength(2);
    expect(dialog).not.toMatch(/mutateAsync\(body\)/);
  });
});
