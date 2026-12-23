import { describe, expect, it } from 'vitest';
import { productionConfigProblems } from '../../bootstrap/env.validation';
import { CleanupRefusedError } from '../storage/cleanup/orphan-cleanup.service';
import { parseRetentionArgs, reportLines } from './retention-cleanup.cli';
import { readRetentionSettings, RETENTION_PERIODS } from './retention-settings';

const read = (env: Record<string, string>) => readRetentionSettings((name) => env[name]);

describe('retention settings', () => {
  it('everything is off without settings, and with 0, empty or false', () => {
    const zeros = Object.fromEntries(Object.values(RETENTION_PERIODS).map((name, i) => [name, i % 2 ? '0' : ' ']));
    for (const env of [{}, { ...zeros, ACCOUNT_DELETION_REMOVES_POSTS: 'false' }]) {
      const { settings, problems } = read(env as Record<string, string>);
      expect(problems).toEqual([]);
      expect(settings.removePosts).toBe(false);
      expect(Object.values(settings.days).every((d) => d === null)).toBe(true);
    }
  });

  it('reads one period per rule', () => {
    const { settings, problems } = read({ RETENTION_VISA_FILES_DAYS: '90', RETENTION_AUDIT_DETAILS_DAYS: ' 365 ', ACCOUNT_DELETION_REMOVES_POSTS: 'true' });
    expect(problems).toEqual([]);
    expect(settings).toMatchObject({ removePosts: true, days: { visaFiles: 90, auditDetails: 365, archivedTravelers: null } });
  });

  it.each(['3', '29', '-90', '90 days', '1e3', '36500', '90.5', 'on'])('refuses %s and leaves the rule off', (value) => {
    const { settings, problems } = read({ RETENTION_VISA_FILES_DAYS: value });
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain('RETENTION_VISA_FILES_DAYS');
    expect(settings.days.visaFiles).toBeNull();
  });

  it('the server does not start in production with an unreadable setting', () => {
    const problems = productionConfigProblems({ NODE_ENV: 'production', ACCOUNT_DELETION_REMOVES_POSTS: 'yes', RETENTION_CLOSED_REPORTS_DAYS: '1' });
    expect(problems.filter((p) => /ACCOUNT_DELETION|RETENTION/.test(p))).toHaveLength(2);
  });
});

describe('retention command', () => {
  it('reports unless it is told to delete, and refuses what it does not know', () => {
    expect(parseRetentionArgs([])).toMatchObject({ apply: false, allowProduction: false, auditDetails: false });
    expect(parseRetentionArgs(['--', '--apply', '--max-deletions=5', '--audit-details'])).toMatchObject({ apply: true, maxDeletions: 5, auditDetails: true });
    for (const bad of ['--aply', '--apply=false', '--max-deletions', '--max-deletions=many']) {
      expect(() => parseRetentionArgs([bad]), bad).toThrow(CleanupRefusedError);
    }
  });

  it('says what would go and why something stays', () => {
    const item = { type: 'traveler', id: 'id-1', since: '2026-01-02T00:00:00.000Z' };
    const lines = reportLines({
      mode: 'report', startedAt: '', finishedAt: '', off: ['visaFiles'],
      rules: [{ rule: 'archivedTravelers', days: 365, due: [item], deleted: [], kept: [{ ...item, id: 'id-2', reason: 'open-work' }], failed: [], truncated: false }],
    }).join('\n');
    expect(lines).toContain('archivedTravelers (365 days): 1 would be deleted, 1 kept, 0 failed');
    expect(lines).toContain('would delete traveler id-1 (since 2026-01-02)');
    expect(lines).toContain('kept (open-work) traveler id-2');
    expect(lines).toContain('off: visaFiles');
  });
});
