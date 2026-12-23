import { ConflictException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma, VisaStatus } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { SystemScoped } from '../../prisma/db-context';
import { AuditService } from '../audit/audit.service';
import { countWrittenContent, deletedAuthors, removeWrittenContent, WrittenContent } from '../auth/written-content';
import { FINISHED_BOOKINGS, FINISHED_REQUESTS, TravelerErasureService } from '../pilgrims/traveler-erasure.service';
import { COMMUNITY_TENANT_SLUG } from '../rbac/catalog';
import { assertMayRun, CleanupRefusedError, DEFAULT_MAX_DELETIONS } from '../storage/cleanup/orphan-cleanup.service';
import { StorageService } from '../storage/storage.service';
import type { Candidate, RetentionItem, RetentionKeepReason, RetentionOptions, RetentionReport, RuleReport } from './retention-report';
import { readRetentionSettings, RetentionPeriod } from './retention-settings';

export const SYSTEM_ACTOR = 'system:retention-cleanup';
const DAY_MS = 86_400_000;
const FINISHED_VISA: VisaStatus[] = ['APPROVED', 'REJECTED', 'EXPIRED', 'CANCELLED'];

type StoredFile = { storageKey?: unknown; driver?: unknown };
const filesOf = (documents: Prisma.JsonValue): StoredFile[] => (Array.isArray(documents) ? (documents as StoredFile[]) : []);
const sum = (content: WrittenContent) => Object.values(content).reduce((a, b) => a + b, 0);

/**
 * Deletes personal data whose keeping period has passed. Every period is a server setting and off
 * by default (retention-settings.ts), so without settings a run looks nothing up.
 *
 * Safety properties:
 *  - reports only, unless `apply` is set;
 *  - bookings, invoices and payments have no rule and are never deleted;
 *  - what is still open stays: moderation reports, bookings, visa cases and visa requests;
 *  - each record is checked again in the transaction that deletes it;
 *  - refuses production without `allowProduction`, refuses unreadable settings, and deletes at most
 *    `maxDeletions` records per run;
 *  - the report and the audit rows hold ids and numbers, never the deleted content.
 *
 * The audit log itself has its own command (audit-details.service.ts): this one runs with the API's
 * database login, which cannot change audit rows.
 */
@Injectable()
export class RetentionCleanupService {
  private readonly logger = new Logger(RetentionCleanupService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
    private readonly erasure: TravelerErasureService,
    private readonly audit: AuditService,
    private readonly config: ConfigService,
  ) {}

  @SystemScoped('jobs.maintenance')
  async run(opts: RetentionOptions = {}): Promise<RetentionReport> {
    assertMayRun({ NODE_ENV: this.config.get<string>('NODE_ENV') ?? process.env.NODE_ENV }, opts);
    const max = opts.maxDeletions ?? DEFAULT_MAX_DELETIONS;
    if (!Number.isInteger(max) || max < 1) throw new CleanupRefusedError('maxDeletions must be a positive whole number.');
    const { settings, problems } = readRetentionSettings((name) => this.config.get<string>(name));
    if (problems.length) throw new CleanupRefusedError(`Nothing was deleted. ${problems.join('. ')}.`);

    const now = opts.now ?? new Date();
    const report: RetentionReport = {
      mode: opts.apply ? 'apply' : 'report', startedAt: new Date().toISOString(), finishedAt: '', off: [], rules: [],
    };
    let left = max;
    const runRule = async (rule: string, days: number | null, find: (before: Date) => Promise<Candidate[]>) => {
      const result: RuleReport = { rule, days, due: [], deleted: [], kept: [], failed: [], truncated: false };
      report.rules.push(result);
      for (const { keep, remove, ...found } of await find(new Date(now.getTime() - (days ?? 0) * DAY_MS))) {
        const item: RetentionItem = { ...found, since: found.since.toISOString() };
        if (keep) {
          result.kept.push({ ...item, reason: keep });
          continue;
        }
        if (left < 1) {
          result.truncated = true;
          continue;
        }
        left--;
        result.due.push(item);
        if (!opts.apply) continue;
        try {
          const { counts, kept } = await remove();
          if (kept) result.kept.push({ ...item, counts, reason: kept });
          else result.deleted.push({ ...item, counts: counts ?? item.counts });
        } catch (err) {
          // Prisma messages can quote values; the class name is enough to look further.
          result.failed.push({ ...item, error: (err as Error).name });
        }
      }
    };

    const rules: [RetentionPeriod, (before: Date) => Promise<Candidate[]>][] = [
      ['deletedAccountMessages', (before) => this.messages(before)],
      ['archivedTravelers', (before) => this.archivedTravelers(before)],
      ['visaFiles', (before) => this.visaFiles(before)],
      ['approvedKyc', (before) => this.approvedKyc(before)],
      ['rejectedKyc', (before) => this.rejectedKyc(before)],
      ['closedReports', (before) => this.closedReports(before)],
      ['closedInquiries', (before) => this.closedInquiries(before)],
      ['closedOrganizationTravelers', (before) => this.closedOrganizationTravelers(before)],
    ];
    if (settings.removePosts) await runRule('deletedAccountPosts', null, () => this.postsOfDeletedAccounts());
    else report.off.push('deletedAccountPosts');
    for (const [rule, find] of rules) {
      const days = settings.days[rule];
      if (days === null) report.off.push(rule);
      else await runRule(rule, days, find);
    }

    report.finishedAt = new Date().toISOString();
    for (const r of report.rules) {
      this.logger.log(`${report.mode} ${r.rule}: due ${r.due.length}, deleted ${r.deleted.length}, kept ${r.kept.length}, failed ${r.failed.length}`);
    }
    return report;
  }

  private log(resource: string, resourceId: string, tenantId: string | undefined, metadata: Record<string, unknown>) {
    return this.audit.log({
      tenantId, actorEmail: SYSTEM_ACTOR, action: 'DELETE', namespace: 'retention', resource, resourceId,
      metadata: { job: 'retention-cleanup', ...metadata },
    });
  }

  /** What an open report held back when the account was deleted, and accounts deleted before the option was on. */
  private async postsOfDeletedAccounts(): Promise<Candidate[]> {
    const found: Candidate[] = [];
    for (const author of await deletedAuthors(this.prisma)) {
      const { removable } = await countWrittenContent(this.prisma, author.id);
      found.push({
        type: 'account', id: author.id, since: author.deletedAt, counts: { ...removable }, keep: sum(removable) ? undefined : 'open-report',
        remove: async () => {
          const { removed, held } = await this.prisma.$transaction((tx) => removeWrittenContent(tx, author.id), { timeout: 60_000 });
          await this.log('user', author.id, undefined, { rule: 'deletedAccountPosts', ...removed, heldForReports: held });
          return { counts: { ...removed } };
        },
      });
    }
    return found;
  }

  private async messages(before: Date): Promise<Candidate[]> {
    // Messages that an open report concerns, or whose sender an open report concerns.
    const heldMessages = await this.openTargets('message');
    const heldPeople = await this.openTargets('user');
    const senders = await this.prisma.message.groupBy({
      by: ['senderId'], where: { sender: { user: { deletedAt: { lt: before } } } }, _count: { _all: true }, orderBy: { senderId: 'asc' },
    });
    const accounts = await this.prisma.socialAccount.findMany({
      where: { id: { in: senders.map((s) => s.senderId) } }, select: { id: true, userId: true, user: { select: { deletedAt: true } } },
    });
    const byId = new Map(accounts.map((a) => [a.id, a]));
    const found: Candidate[] = [];
    for (const { senderId } of senders) {
      const { userId, user } = byId.get(senderId)!;
      const mine = { senderId, id: { notIn: heldMessages } };
      const messages = heldPeople.includes(userId) ? 0 : await this.prisma.message.count({ where: mine });
      found.push({
        type: 'account', id: userId, since: user.deletedAt!, counts: { messages }, keep: messages ? undefined : 'open-report',
        remove: async () => {
          const count = await this.prisma.$transaction(async (tx) => {
            const open = await tx.contentReport.findMany({
              where: { status: 'open', OR: [{ targetType: 'message', targetUserId: userId }, { targetType: 'user', targetId: userId }] },
              select: { targetType: true, targetId: true },
            });
            if (open.some((r) => r.targetType === 'user')) return null;
            // Notices to the other person quote the message.
            await tx.notification.deleteMany({ where: { actorId: userId, type: 'MESSAGE' } });
            return (await tx.message.deleteMany({ where: { senderId, id: { notIn: [...heldMessages, ...open.map((r) => r.targetId)] } } })).count;
          });
          if (count === null) return { kept: 'open-report' };
          await this.log('user', userId, undefined, { rule: 'deletedAccountMessages', messages: count });
          return { counts: { messages: count } };
        },
      });
    }
    return found;
  }

  private async openTargets(targetType: string): Promise<string[]> {
    const open = await this.prisma.contentReport.findMany({ where: { status: 'open', targetType }, select: { targetId: true }, distinct: ['targetId'] });
    return open.map((r) => r.targetId);
  }

  private async archivedTravelers(before: Date): Promise<Candidate[]> {
    const travelers = await this.prisma.pilgrim.findMany({
      where: { deletedAt: { lt: before }, erasedAt: null }, select: { id: true, tenantId: true, deletedAt: true }, orderBy: [{ deletedAt: 'asc' }, { id: 'asc' }],
    });
    const found: Candidate[] = [];
    for (const t of travelers) found.push(await this.traveler(t.tenantId, t.id, t.deletedAt!, { archivedBefore: before }));
    return found;
  }

  private async traveler(tenantId: string, id: string, since: Date, only: { archivedBefore?: Date; alsoActive?: true }): Promise<Candidate> {
    const open = await this.erasure.openWork(tenantId, id);
    return {
      type: 'traveler', id, since, keep: open.bookings + open.cases + open.requests ? 'open-work' : undefined,
      // Writes its own audit row.
      remove: () => this.unlessOpen(async () => {
        const { visaCases, visaRequests, filesRemoved } = await this.erasure.erase({ tenantId, email: SYSTEM_ACTOR }, id, only);
        return { visaCases, visaRequests, filesRemoved };
      }),
    };
  }

  /** Work that was opened, or a record that was restored, since the list was made. */
  private async unlessOpen(erase: () => Promise<Record<string, number>>): Promise<{ counts?: Record<string, number>; kept?: RetentionKeepReason }> {
    try {
      return { counts: await erase() };
    } catch (err) {
      if (err instanceof ConflictException) return { kept: 'open-work' };
      if (err instanceof NotFoundException) return { kept: 'changed-meanwhile' };
      throw err;
    }
  }

  /** The case, its result and its dates stay; the documents and their files go. */
  private async visaFiles(before: Date): Promise<Candidate[]> {
    const withDocuments = await this.prisma.visaDocument.findMany({ select: { applicationId: true }, distinct: ['applicationId'] });
    const cases = await this.prisma.visaApplication.findMany({
      where: { status: { in: FINISHED_VISA }, OR: [{ id: { in: withDocuments.map((d) => d.applicationId) } }, { NOT: { documents: { equals: [] } } }] },
      select: { id: true, tenantId: true, pilgrimId: true, bookingId: true, status: true, rejectedAt: true, expiresAt: true, updatedAt: true },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
    const found: Candidate[] = [];
    for (const c of cases) {
      const { open, end } = await this.visaCaseEnd(this.prisma, c);
      if (end && end >= before) continue;
      found.push({
        type: 'visa_case', id: c.id, since: end ?? c.updatedAt, keep: open ? 'open-work' : end ? undefined : 'no-end-date',
        remove: async () => {
          const counts = await this.prisma.$transaction(async (tx) => {
            const claimed = await tx.visaApplication.updateMany({ where: { id: c.id, status: c.status, updatedAt: c.updatedAt }, data: { documents: [] } });
            if (!claimed.count || (await this.visaCaseEnd(tx, c)).open) throw new NotFoundException();
            const elsewhere = await tx.visaDocumentVersion.count({ where: { document: { applicationId: c.id }, driver: { not: this.storage.driver }, storageKey: { not: null } } });
            if (elsewhere) throw new Error('stored with the inactive driver');
            const documents = (await tx.visaDocument.deleteMany({ where: { applicationId: c.id } })).count;
            // Last: files cannot be rolled back. If one stays behind the list stays too, to try again.
            const files = await this.storage.removePrivateFolder(`visa-documents/${c.id}`);
            if (files.failed) throw new Error('a stored file was not deleted');
            return { documents, filesRemoved: files.removed };
          }, { timeout: 60_000 }).catch((err) => {
            if (err instanceof NotFoundException) return null;
            throw err;
          });
          if (!counts) return { kept: 'changed-meanwhile' };
          await this.log('visa_application', c.id, c.tenantId, { rule: 'visaFiles', ...counts });
          return { counts };
        },
      });
    }
    return found;
  }

  /** When a finished visa case ended: the last trip it was for, else the refusal, the cancellation or the visa's own end. */
  private async visaCaseEnd(
    db: Prisma.TransactionClient,
    c: { id: string; tenantId: string; pilgrimId: string | null; bookingId: string | null; status: VisaStatus; rejectedAt: Date | null; expiresAt: Date | null; updatedAt: Date },
  ): Promise<{ open: boolean; end: Date | null }> {
    const trips = [...(c.bookingId ? [{ id: c.bookingId }] : []), ...(c.pilgrimId ? [{ pilgrims: { some: { pilgrimId: c.pilgrimId } } }] : [])];
    const bookings = trips.length
      ? await db.booking.findMany({ where: { tenantId: c.tenantId, OR: trips }, select: { status: true, returnDate: true } })
      : [];
    const requests = await db.visaServiceRequest.count({ where: { tenantId: c.tenantId, visaApplicationId: c.id, status: { notIn: FINISHED_REQUESTS } } });
    const open = requests > 0 || bookings.some((b) => !FINISHED_BOOKINGS.includes(b.status));
    if (c.status === 'REJECTED') return { open, end: c.rejectedAt ?? c.updatedAt };
    if (c.status === 'CANCELLED') return { open, end: c.updatedAt };
    const returns = bookings.flatMap((b) => (b.returnDate ? [b.returnDate.getTime()] : []));
    return { open, end: returns.length ? new Date(Math.max(...returns)) : c.expiresAt };
  }

  private async approvedKyc(before: Date): Promise<Candidate[]> {
    // An active or suspended organization keeps the documents it was approved with.
    const records = await this.prisma.tenantKyc.findMany({
      where: { verifiedAt: { not: null }, tenant: { deletedAt: { lt: before } }, NOT: { documents: { equals: [] } } },
      select: { id: true, tenantId: true, documents: true, tenant: { select: { deletedAt: true } } }, orderBy: { id: 'asc' },
    });
    return records.map((r) => this.kyc(r, r.tenant.deletedAt!, 'approvedKyc'));
  }

  private async rejectedKyc(before: Date): Promise<Candidate[]> {
    const rejected = await this.prisma.tenantKyc.findMany({
      where: { verifiedAt: null, rejectionReason: { not: null }, updatedAt: { lt: before }, NOT: { documents: { equals: [] } } },
      select: { id: true, tenantId: true, documents: true, updatedAt: true }, orderBy: { id: 'asc' },
    });
    // Replaced: the whole organization was approved again later. An approved change of one detail replaces nothing.
    const renewals = await this.prisma.tenantKyc.findMany({
      where: { verifiedAt: { lt: before }, requestedChanges: { equals: Prisma.DbNull } }, select: { tenantId: true, verifiedAt: true }, orderBy: { verifiedAt: 'asc' },
    });
    const approved = await this.prisma.tenantKyc.findMany({
      where: { verifiedAt: { lt: before }, tenantId: { in: renewals.map((r) => r.tenantId) }, NOT: { documents: { equals: [] } } },
      select: { id: true, tenantId: true, documents: true, verifiedAt: true }, orderBy: { id: 'asc' },
    });
    const replaced = approved.flatMap((r) => {
      const next = renewals.find((n) => n.tenantId === r.tenantId && n.verifiedAt! > r.verifiedAt!);
      return next ? [this.kyc(r, next.verifiedAt!, 'rejectedKyc')] : [];
    });
    return [...rejected.map((r) => this.kyc(r, r.updatedAt, 'rejectedKyc')), ...replaced];
  }

  /** The decision stays; the documents go, except a file that another submission still shows. */
  private kyc(record: { id: string; tenantId: string; documents: Prisma.JsonValue }, since: Date, rule: RetentionPeriod): Candidate {
    const { id, tenantId } = record;
    return {
      type: 'verification', id, since, counts: { documents: filesOf(record.documents).length },
      remove: async () => {
        const counts = await this.prisma.$transaction(async (tx) => {
          const claimed = await tx.tenantKyc.updateMany({ where: { id, documents: { equals: record.documents as Prisma.InputJsonValue } }, data: { documents: [] } });
          if (!claimed.count) return null;
          const others = await tx.tenantKyc.findMany({ where: { tenantId, id: { not: id } }, select: { documents: true } });
          const shown = new Set(others.flatMap((o) => filesOf(o.documents).map((d) => d.storageKey)));
          let filesRemoved = 0;
          for (const { storageKey, driver } of filesOf(record.documents)) {
            // Only files in the organization's own folder.
            if (typeof storageKey !== 'string' || !storageKey.startsWith(`kyc/${tenantId}/`) || storageKey.includes('..') || shown.has(storageKey)) continue;
            if ((driver ?? 'local') !== this.storage.driver) throw new Error('stored with the inactive driver');
            await this.storage.deleteObject({ storageKey, visibility: 'private' });
            filesRemoved++;
          }
          return { filesRemoved };
        }, { timeout: 60_000 });
        if (!counts) return { kept: 'changed-meanwhile' };
        await this.log('tenant_kyc', id, tenantId, { rule, ...counts });
        return { counts };
      },
    };
  }

  private async closedReports(before: Date): Promise<Candidate[]> {
    // The report that suspended somebody is also what lifts the suspension again, so it stays that long.
    const closed = { status: { not: 'open' }, resolvedAt: { lt: before }, NOT: { targetType: 'user', targetHidden: true } } satisfies Prisma.ContentReportWhereInput;
    const [reports, postReports] = await Promise.all([
      this.prisma.contentReport.findMany({ where: closed, select: { id: true, resolvedAt: true }, orderBy: [{ resolvedAt: 'asc' }, { id: 'asc' }] }),
      this.prisma.postReport.findMany({ where: { resolvedAt: { lt: before } }, select: { id: true, resolvedAt: true }, orderBy: [{ resolvedAt: 'asc' }, { id: 'asc' }] }),
    ]);
    return [
      ...reports.map((r) => this.row('content_report', r.id, r.resolvedAt!, 'closedReports', () => this.prisma.contentReport.deleteMany({ where: { id: r.id, ...closed } }))),
      ...postReports.map((r) => this.row('post_report', r.id, r.resolvedAt!, 'closedReports', () => this.prisma.postReport.deleteMany({ where: { id: r.id, resolvedAt: { lt: before } } }))),
    ];
  }

  private async closedInquiries(before: Date): Promise<Candidate[]> {
    const closed = { status: { in: ['RESOLVED', 'ARCHIVED'] }, updatedAt: { lt: before } } satisfies Prisma.PublicInquiryWhereInput;
    const rows = await this.prisma.publicInquiry.findMany({ where: closed, select: { id: true, updatedAt: true }, orderBy: [{ updatedAt: 'asc' }, { id: 'asc' }] });
    return rows.map((r) => this.row('public_inquiry', r.id, r.updatedAt, 'closedInquiries', () => this.prisma.publicInquiry.deleteMany({ where: { id: r.id, ...closed } })));
  }

  /** A row that goes as a whole, if it still meets the rule. */
  private row(type: string, id: string, since: Date, rule: RetentionPeriod, remove: () => Promise<{ count: number }>): Candidate {
    return {
      type, id, since,
      remove: async () => {
        if (!(await remove()).count) return { kept: 'changed-meanwhile' };
        await this.log(type, id, undefined, { rule });
        return {};
      },
    };
  }

  /** Traveler records, visa cases and visa requests of organizations nobody is left in. Bookings, invoices and payments stay. */
  private async closedOrganizationTravelers(before: Date): Promise<Candidate[]> {
    const tenants = await this.prisma.tenant.findMany({
      where: { type: { not: 'PLATFORM' }, slug: { not: COMMUNITY_TENANT_SLUG }, users: { some: {}, none: { deletedAt: null, status: { not: 'INACTIVE' } } } },
      select: { id: true }, orderBy: { id: 'asc' },
    });
    const found: Candidate[] = [];
    for (const { id: tenantId } of tenants) {
      const closedOn = await this.closedOn(tenantId);
      if (!closedOn || closedOn >= before) continue;
      // Somebody may have come back since the list was made.
      const ifStillClosed = (candidate: Candidate): Candidate => ({
        ...candidate,
        remove: async () => ((await this.closedOn(tenantId))?.getTime() === closedOn.getTime() ? candidate.remove() : { kept: 'changed-meanwhile' }),
      });
      const travelers = await this.prisma.pilgrim.findMany({ where: { tenantId, erasedAt: null }, select: { id: true }, orderBy: { id: 'asc' } });
      for (const t of travelers) found.push(ifStillClosed(await this.traveler(tenantId, t.id, closedOn, { alsoActive: true })));
      for (const { kind, id, open } of await this.erasure.withoutRecord(tenantId)) {
        found.push(ifStillClosed({
          type: kind === 'visa_application' ? 'visa_case' : 'visa_request', id, since: closedOn, keep: open ? 'open-work' : undefined,
          remove: () => this.unlessOpen(() => this.erasure.eraseWithoutRecord({ tenantId, email: SYSTEM_ACTOR }, kind, id)),
        }));
      }
    }
    return found;
  }

  /** The day the last member left, or null while somebody can still sign in. A switched-off member counts from the last change. */
  private async closedOn(tenantId: string): Promise<Date | null> {
    const members = await this.prisma.user.findMany({ where: { tenantId }, select: { deletedAt: true, status: true, updatedAt: true } });
    if (!members.length || members.some((m) => !m.deletedAt && m.status !== 'INACTIVE')) return null;
    return new Date(Math.max(...members.map((m) => (m.deletedAt ?? m.updatedAt).getTime())));
  }
}
