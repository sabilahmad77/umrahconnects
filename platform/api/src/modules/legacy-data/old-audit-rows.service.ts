import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma } from '@prisma/client';
import { isDeepStrictEqual } from 'util';
import { SystemScoped } from '../../prisma/db-context';
import { PrismaService } from '../../prisma/prisma.service';
import { auditDetails, auditStates } from '../audit/audit-details';
import { AuditService } from '../audit/audit.service';
import { assertMayRun } from '../storage/cleanup/orphan-cleanup.service';
import type { OldAuditRowsReport, OldDataOptions } from './old-data-report';

const PAGE = 500;
const RESOURCES = ['visa_service_request', 'visa_document', 'pilgrim_account_link'];

interface Content {
  beforeState: unknown;
  afterState: unknown;
  metadata: unknown;
}

/** What today's version would have written for this row. Applying it twice changes nothing more. */
export function currentContent(resource: string, row: Content): Content {
  if (resource === 'pilgrim_account_link') {
    if (!row.metadata || typeof row.metadata !== 'object' || Array.isArray(row.metadata)) return row;
    const { invitedEmail: _, ...metadata } = row.metadata as Record<string, unknown>;
    return { ...row, metadata };
  }
  const states = auditStates(resource, row.beforeState, row.afterState);
  return {
    beforeState: states.beforeState ?? null,
    afterState: states.afterState ?? null,
    metadata: auditDetails(resource, row.metadata) ?? null,
  };
}

/**
 * Takes traveler details out of audit rows written before the log was limited to what changed and
 * when. The rows stay, with who, what and when.
 *
 * The API's own database login may only add audit rows, never change them, and that stays so. This
 * step therefore needs the database owner and runs as a command of its own, outside the API.
 */
@Injectable()
export class OldAuditRowsService {
  private readonly logger = new Logger(OldAuditRowsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly config: ConfigService,
  ) {}

  @SystemScoped('jobs.maintenance')
  async run(opts: OldDataOptions = {}): Promise<OldAuditRowsReport> {
    assertMayRun({ NODE_ENV: this.config.get<string>('NODE_ENV') ?? process.env.NODE_ENV }, opts);
    const report: OldAuditRowsReport = { mode: opts.apply ? 'apply' : 'report', checked: 0, due: 0, cleaned: 0, recoveryCopies: 0 };
    let after: string | undefined;
    for (;;) {
      const rows = await this.prisma.auditLog.findMany({
        where: { resource: { in: RESOURCES }, ...(after && { id: { gt: after } }) },
        orderBy: { id: 'asc' }, take: PAGE,
        select: { id: true, resource: true, beforeState: true, afterState: true, metadata: true },
      });
      if (!rows.length) break;
      after = rows[rows.length - 1].id;
      const updates: Prisma.PrismaPromise<unknown>[] = [];
      for (const { id, resource, ...content } of rows) {
        report.checked++;
        if ((content.metadata as Record<string, unknown> | null)?.legacyDocumentsCleared === true) {
          report.recoveryCopies++;
          continue;
        }
        const current = currentContent(resource, content);
        if (isDeepStrictEqual(current, content)) continue;
        report.due++;
        updates.push(this.prisma.auditLog.update({
          where: { id }, select: { id: true },
          data: { beforeState: json(current.beforeState), afterState: json(current.afterState), metadata: json(current.metadata) },
        }));
      }
      if (!opts.apply || !updates.length) continue;
      await this.prisma.$transaction(updates);
      report.cleaned += updates.length;
    }
    if (report.cleaned) {
      await this.audit.log({
        actorEmail: 'system:old-data-cleanup', action: 'UPDATE', namespace: 'audit', resource: 'audit_log',
        metadata: { job: 'old-data-cleanup', cleaned: report.cleaned },
      });
    }
    this.logger.log(`${report.mode} audit rows: due ${report.due}, cleaned ${report.cleaned}`);
    return report;
  }
}

const json = (value: unknown) => (value === null || value === undefined ? Prisma.DbNull : (value as Prisma.InputJsonValue));
