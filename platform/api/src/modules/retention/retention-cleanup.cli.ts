/**
 * Deletes personal data whose keeping period has passed (Nest application context CLI).
 * Periods are server settings and all off by default: see retention-settings.ts.
 *
 *   Report (default; lists what would be deleted, deletes nothing):
 *     pnpm --filter @umrah-connects/api retention:cleanup
 *   Delete:
 *     pnpm --filter @umrah-connects/api retention:cleanup --apply
 *   Email, IP address and device in old audit rows. Needs the database owner in DATABASE_URL:
 *     pnpm --filter @umrah-connects/api retention:cleanup --audit-details [--apply]
 *   Compiled image (production requires the explicit flag):
 *     node dist/src/modules/retention/retention-cleanup.cli.js --allow-production
 *
 * Options:
 *   --apply               delete (otherwise report only)
 *   --audit-details       only the audit log step, instead of everything else
 *   --max-deletions=<n>   at most n records per run (default 1000; audit rows 100000)
 *   --allow-production    required when NODE_ENV=production
 *   --json                print the full report as JSON
 *
 * Exit codes: 0 done, 1 error or some deletions failed, 2 refused (nothing deleted).
 */
import { NestFactory } from '@nestjs/core';
import { assertMayRun, CleanupRefusedError } from '../storage/cleanup/orphan-cleanup.service';
import { AuditDetailsReport, AuditDetailsService } from './audit-details.service';
import { AuditDetailsModule, RetentionCleanupModule } from './retention-cleanup.module';
import { RetentionCleanupService } from './retention-cleanup.service';
import type { RetentionItem, RetentionOptions, RetentionReport } from './retention-report';

export interface RetentionCliArgs extends RetentionOptions {
  auditDetails: boolean;
  json: boolean;
  help: boolean;
}

export function parseRetentionArgs(argv: string[]): RetentionCliArgs {
  const args: RetentionCliArgs = { apply: false, allowProduction: false, auditDetails: false, json: false, help: false };
  for (const raw of argv) {
    if (raw === '--') continue;
    const [flag, value] = raw.split('=', 2);
    if (flag === '--max-deletions') {
      if (!/^\d+$/.test(value ?? '')) throw new CleanupRefusedError(`${flag} needs a number, e.g. ${flag}=100`);
      args.maxDeletions = Number(value);
      continue;
    }
    switch (raw) {
      case '--apply': args.apply = true; break;
      case '--audit-details': args.auditDetails = true; break;
      case '--allow-production': args.allowProduction = true; break;
      case '--json': args.json = true; break;
      case '--help': case '-h': args.help = true; break;
      default: throw new CleanupRefusedError(`Unknown option ${raw}. Use --help.`);
    }
  }
  return args;
}

const line = (what: string, i: RetentionItem) => {
  const counts = Object.entries(i.counts ?? {}).filter(([, n]) => n).map(([name, n]) => `${name} ${n}`).join(', ');
  return `  ${what} ${i.type} ${i.id} (since ${i.since.slice(0, 10)}${counts ? `; ${counts}` : ''})`;
};

export function reportLines(report: RetentionReport): string[] {
  const apply = report.mode === 'apply';
  const lines = [`retention-cleanup ${report.mode}`];
  if (!report.rules.length) lines.push('every rule is off: nothing was looked up and nothing is deleted');
  for (const r of report.rules) {
    lines.push(`${r.rule}${r.days === null ? '' : ` (${r.days} days)`}: ${apply ? `${r.deleted.length} deleted` : `${r.due.length} would be deleted`}, ${r.kept.length} kept, ${r.failed.length} failed`);
    lines.push(...(apply ? r.deleted : r.due).map((i) => line(apply ? 'deleted' : 'would delete', i)));
    lines.push(...r.kept.map((i) => line(`kept (${i.reason})`, i)));
    lines.push(...r.failed.map((i) => line(`FAILED (${i.error})`, i)));
    if (r.truncated) lines.push('  more are due than one run may delete (--max-deletions)');
  }
  if (report.rules.length && report.off.length) lines.push(`off: ${report.off.join(', ')}`);
  lines.push('bookings, invoices and payments are never deleted by this command');
  return lines;
}

const auditLines = (r: AuditDetailsReport) => [
  r.days === null
    ? 'auditDetails: off, nothing was looked up or changed'
    : `auditDetails ${r.mode} (${r.days} days): ${r.due} row(s) hold an email, IP address or device; ${r.cleared} cleared${r.truncated ? ' (more remain)' : ''}`,
];

async function main() {
  let args: RetentionCliArgs;
  try {
    args = parseRetentionArgs(process.argv.slice(2));
    if (args.help) {
      process.stdout.write('See the header of retention-cleanup.cli.ts for usage.\n');
      return 0;
    }
    // Checked before connecting to anything.
    assertMayRun(process.env, args);
  } catch (err) {
    process.stderr.write(`${(err as Error).message}\n`);
    return 2;
  }

  const app = await NestFactory.createApplicationContext(args.auditDetails ? AuditDetailsModule : RetentionCleanupModule, { logger: ['error', 'warn'] });
  const print = (report: object, lines: string[]) => process.stdout.write(`${args.json ? JSON.stringify(report, null, 2) : lines.join('\n')}\n`);
  try {
    if (args.auditDetails) {
      const report = await app.get(AuditDetailsService).run(args);
      print(report, auditLines(report));
      return 0;
    }
    const report = await app.get(RetentionCleanupService).run(args);
    print(report, reportLines(report));
    return report.rules.some((r) => r.failed.length) ? 1 : 0;
  } catch (err) {
    process.stderr.write(`${(err as Error).message}\n`);
    return err instanceof CleanupRefusedError ? 2 : 1;
  } finally {
    await app.close();
  }
}

if (require.main === module) {
  main().then(
    (code) => process.exit(code),
    (err) => {
      process.stderr.write(`${(err as Error)?.stack ?? err}\n`);
      process.exit(1);
    },
  );
}
