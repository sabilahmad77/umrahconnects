/**
 * One-time clean-up of data stored by older versions (Nest application context CLI). Run it once,
 * after the upgrade and before the platform opens. Safe to stop and to run again.
 *
 *   Report (default; says what would change, changes nothing):
 *     pnpm --filter @umrah-connects/api old-data:cleanup
 *   Change it:
 *     pnpm --filter @umrah-connects/api old-data:cleanup --apply
 *   Traveler details in old audit rows. Needs the database owner in DATABASE_URL:
 *     pnpm --filter @umrah-connects/api old-data:cleanup --audit-rows [--apply]
 *   Compiled image (production requires the explicit flag):
 *     node dist/src/modules/legacy-data/old-data-cleanup.cli.js --allow-production
 *
 * Options:
 *   --apply               change the data (otherwise report only)
 *   --audit-rows          only the audit log step, instead of the files
 *   --allow-production    required when NODE_ENV=production
 *   --json                print the full report as JSON
 *
 * Exit codes: 0 done, 1 error or some files failed, 2 refused (nothing changed).
 */
import { NestFactory } from '@nestjs/core';
import { assertMayRun, CleanupRefusedError } from '../storage/cleanup/orphan-cleanup.service';
import { OldAuditRowsService } from './old-audit-rows.service';
import { OldAuditRowsModule, OldFilesModule } from './old-data-cleanup.module';
import type { OldAuditRowsReport, OldDataOptions, OldFilesReport } from './old-data-report';
import { OldFilesService } from './old-files.service';

export interface OldDataCliArgs extends OldDataOptions {
  auditRows: boolean;
  json: boolean;
  help: boolean;
}

export function parseOldDataArgs(argv: string[]): OldDataCliArgs {
  const args: OldDataCliArgs = { apply: false, allowProduction: false, auditRows: false, json: false, help: false };
  for (const raw of argv) {
    switch (raw) {
      case '--': break;
      case '--apply': args.apply = true; break;
      case '--audit-rows': args.auditRows = true; break;
      case '--allow-production': args.allowProduction = true; break;
      case '--json': args.json = true; break;
      case '--help': case '-h': args.help = true; break;
      default: throw new CleanupRefusedError(`Unknown option ${raw}. Use --help.`);
    }
  }
  return args;
}

export function fileLines(r: OldFilesReport): string[] {
  const apply = r.mode === 'apply';
  const { pictures: p, documents: d } = r;
  const list = (title: string, items: string[]) => (items.length ? [`${title}: ${items.length}`, ...items.map((i) => `  ${i}`)] : []);
  const failed = [...p.failed, ...d.failed];
  return [
    `old-data-cleanup ${r.mode} (storage: ${r.driver})`,
    `pictures: ${p.checked} checked, ${p.due.length} with hidden details, ${apply ? `${p.cleaned.length} cleaned` : 'none changed'}`,
    ...(p.registerDue ? [`picture records with an old size: ${p.registerDue}, ${p.registerCorrected} corrected`] : []),
    `visa documents in the old public folder: ${d.due.length}, ${apply ? `${d.moved.length} moved to private storage` : 'none changed'}`,
    ...list('damaged pictures with hidden details, left as they are', p.damaged),
    ...list('files among the pictures that are no picture, left as they are', p.notPictures),
    ...list('visa documents whose file is missing, to be uploaded again', d.missing),
    ...list('files in the old folder that no record names, left as they are', d.unreferenced),
    ...(failed.length ? [`FAILED: ${failed.length}`, ...failed.map((f) => `  ${f.item}: ${f.error}`)] : []),
    ...(r.review.length ? ['for a person to look at, never changed by this command:'] : []),
    ...r.review.map((v) => `  ${v.count} x ${v.what} (organization ${v.tenantId ?? 'none'})`),
  ];
}

export const auditLines = (r: OldAuditRowsReport) => [
  `old-data-cleanup audit rows ${r.mode}: ${r.checked} checked, ${r.due} with traveler details, ${r.cleaned} cleaned`,
  ...(r.recoveryCopies ? [`${r.recoveryCopies} row(s) kept whole: each is the only copy of a document list that was replaced`] : []),
];

async function main() {
  let args: OldDataCliArgs;
  try {
    args = parseOldDataArgs(process.argv.slice(2));
    if (args.help) {
      process.stdout.write('See the header of old-data-cleanup.cli.ts for usage.\n');
      return 0;
    }
    // Checked before connecting to anything.
    assertMayRun(process.env, args);
  } catch (err) {
    process.stderr.write(`${(err as Error).message}\n`);
    return 2;
  }

  const app = await NestFactory.createApplicationContext(args.auditRows ? OldAuditRowsModule : OldFilesModule, { logger: ['error', 'warn'] });
  const print = (report: object, lines: string[]) => process.stdout.write(`${args.json ? JSON.stringify(report, null, 2) : lines.join('\n')}\n`);
  try {
    if (args.auditRows) {
      const report = await app.get(OldAuditRowsService).run(args);
      print(report, auditLines(report));
      return 0;
    }
    const report = await app.get(OldFilesService).run(args);
    print(report, fileLines(report));
    return report.pictures.failed.length || report.documents.failed.length ? 1 : 0;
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
