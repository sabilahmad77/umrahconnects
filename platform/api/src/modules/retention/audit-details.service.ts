import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { SystemScoped } from '../../prisma/db-context';
import { PrismaService } from '../../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { assertMayRun, CleanupRefusedError } from '../storage/cleanup/orphan-cleanup.service';
import type { RetentionOptions } from './retention-report';
import { readRetentionSettings } from './retention-settings';

export const DEFAULT_MAX_AUDIT_ROWS = 100_000;
const BATCH = 5_000;

export interface AuditDetailsReport {
  mode: 'report' | 'apply';
  /** null = off. */
  days: number | null;
  /** Rows past the period that still hold an email, an IP address or a device. */
  due: number;
  cleared: number;
  truncated: boolean;
}

/**
 * Takes the email, IP address and device out of old audit rows. The row stays, with who (as an id),
 * what and when.
 *
 * The API's own database login may only add audit rows, never change them, and that stays so. This
 * step therefore needs the database owner and runs as a command of its own, outside the API.
 */
@Injectable()
export class AuditDetailsService {
  private readonly logger = new Logger(AuditDetailsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly config: ConfigService,
  ) {}

  @SystemScoped('jobs.maintenance')
  async run(opts: RetentionOptions = {}): Promise<AuditDetailsReport> {
    assertMayRun({ NODE_ENV: this.config.get<string>('NODE_ENV') ?? process.env.NODE_ENV }, opts);
    const max = opts.maxDeletions ?? DEFAULT_MAX_AUDIT_ROWS;
    if (!Number.isInteger(max) || max < 1) throw new CleanupRefusedError('maxDeletions must be a positive whole number.');
    const { settings, problems } = readRetentionSettings((name) => this.config.get<string>(name));
    if (problems.length) throw new CleanupRefusedError(`Nothing was changed. ${problems.join('. ')}.`);

    const days = settings.days.auditDetails;
    const report: AuditDetailsReport = { mode: opts.apply ? 'apply' : 'report', days, due: 0, cleared: 0, truncated: false };
    if (days === null) return report;
    const before = new Date((opts.now ?? new Date()).getTime() - days * 86_400_000);
    // Rows of the platform's own jobs carry a job name instead of a person's address.
    const [{ due }] = await this.prisma.$queryRaw<{ due: number }[]>`
      SELECT count(*)::int AS due FROM audit.audit_logs
       WHERE occurred_at < ${before} AND (actor_email NOT LIKE 'system:%' OR ip_address IS NOT NULL OR user_agent IS NOT NULL)`;
    report.due = due;
    report.truncated = due > max;
    if (!opts.apply) return report;

    while (report.cleared < max) {
      const limit = Math.min(BATCH, max - report.cleared);
      const cleared = await this.prisma.$executeRaw`
        UPDATE audit.audit_logs SET ip_address = NULL, user_agent = NULL,
               actor_email = CASE WHEN actor_email LIKE 'system:%' THEN actor_email END
         WHERE id IN (SELECT id FROM audit.audit_logs
                       WHERE occurred_at < ${before} AND (actor_email NOT LIKE 'system:%' OR ip_address IS NOT NULL OR user_agent IS NOT NULL)
                       ORDER BY occurred_at LIMIT ${limit})`;
      report.cleared += cleared;
      if (cleared < limit) break;
    }
    if (report.cleared) {
      await this.audit.log({
        actorEmail: 'system:retention-cleanup', action: 'UPDATE', namespace: 'retention', resource: 'audit_log',
        metadata: { job: 'retention-cleanup', rule: 'auditDetails', days, before: before.toISOString(), cleared: report.cleared },
      });
    }
    this.logger.log(`apply auditDetails: due ${report.due}, cleared ${report.cleared}`);
    return report;
  }
}
