import { Injectable, Logger, OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';
import { saudiDay } from '../../common/dates';
import { SystemScoped } from '../../prisma/db-context';
import { PrismaService } from '../../prisma/prisma.service';
import type { NoticeEmail } from '../notifications/notice-emails';
import { NotificationsService } from '../notifications/notifications.service';
import { VISIBLE_ORGANIZATION } from '../travelers/traveler-links.service';
import { ExpiringRecord, expiringRecords, LEAD_DAYS, REMINDER_KINDS, ReminderKind } from './expiring-records';

const HOUR_MS = 60 * 60_000;
const SAUDI_OFFSET_HOURS = 3;

interface Wording {
  /** Who may open the record. */
  permission: string;
  type: 'VISA_STATUS' | 'BOOKING_STATUS';
  email: NoticeEmail;
  one: { title: string; body: (day: string) => string; link: (id: string) => string };
  many: { title: (n: number) => string; body: (days: number, day: string) => string; link: string };
}

/** No names or document numbers, here either: a notice outlives a deleted record. */
const WORDING: Record<ReminderKind, Wording> = {
  PASSPORT: {
    permission: 'crm:pilgrim:read', type: 'VISA_STATUS', email: 'passport-expiring',
    one: { title: 'A traveler’s passport expires soon', body: (day) => `It expires on ${day}. Open the record to see whose it is.`, link: (id) => `/pilgrims/${id}` },
    many: { title: (n) => `${n} travelers’ passports expire soon`, body: (days, day) => `They expire within ${days} days, the first on ${day}.`, link: '/pilgrims?expiring=1' },
  },
  VISA: {
    permission: 'visa:application:read', type: 'VISA_STATUS', email: 'visa-expiring',
    one: { title: 'A traveler’s visa expires soon', body: (day) => `It expires on ${day}. Open the application to see whose it is.`, link: (id) => `/compliance/${id}` },
    many: { title: (n) => `${n} visas expire soon`, body: (days, day) => `They expire within ${days} days, the first on ${day}.`, link: '/compliance?expiring=1' },
  },
  LICENCE: {
    permission: 'transport:vehicle:read', type: 'BOOKING_STATUS', email: 'licence-expiring',
    one: { title: 'A driver’s licence expires soon', body: (day) => `It expires on ${day}. A driver cannot be given trips after that day.`, link: (id) => `/transport/drivers/${id}` },
    many: { title: (n) => `${n} drivers’ licences expire soon`, body: (days, day) => `They expire within ${days} days, the first on ${day}.`, link: '/transport/drivers?expiring=1' },
  },
};

const showDay = (day: Date) => day.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });

/**
 * Tells the staff who may open a record that its passport, visa or driver licence runs out soon.
 * Each record is announced once per expiry date: a corrected or renewed date counts as a new one.
 * An organization gets at most one notice of each kind a day, so a long list is one notice and one
 * email. What became due after that day's notice waits for the next day.
 */
@Injectable()
export class ExpiryRemindersService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(ExpiryRemindersService.name);
  private timer?: NodeJS.Timeout;

  constructor(
    private prisma: PrismaService,
    private notifications: NotificationsService,
  ) {}

  onApplicationBootstrap() {
    if (process.env.NODE_ENV === 'test') return;
    this.timer = setInterval(() => void this.tick(), HOUR_MS);
    this.timer.unref();
  }

  onModuleDestroy() {
    clearInterval(this.timer);
  }

  /** Every hour, so a restart skips no day, but nobody is emailed at night. */
  private async tick(now = new Date()) {
    const hour = (now.getUTCHours() + SAUDI_OFFSET_HOURS) % 24;
    if (hour < 8 || hour >= 20) return;
    try {
      const announced = await this.run(now);
      if (announced) this.logger.log(`Expiry reminders: ${announced} record(s) announced`);
    } catch (err) {
      this.logger.error(`Expiry reminders failed: ${(err as Error).name}`);
    }
  }

  /** Announces what is due and returns how many records that was. */
  @SystemScoped('jobs.maintenance')
  async run(now = new Date()): Promise<number> {
    const today = saudiDay(now);
    // A date that has passed is never announced again.
    await this.prisma.expiryReminder.deleteMany({ where: { expiresOn: { lt: today } } });
    const organizations = await this.prisma.tenant.findMany({ where: VISIBLE_ORGANIZATION, select: { id: true } });
    let announced = 0;
    for (const { id } of organizations) {
      for (const kind of REMINDER_KINDS) {
        try {
          announced += await this.remind(id, kind, today);
        } catch (err) {
          // One organization's trouble must not keep the others from their reminders.
          this.logger.warn(`Expiry reminder ${kind} failed for an organization: ${(err as Error).name}`);
        }
      }
    }
    return announced;
  }

  private async remind(tenantId: string, kind: ReminderKind, today: Date): Promise<number> {
    const records = await expiringRecords(this.prisma, kind, tenantId, today);
    if (!records.length) return 0;
    const done = await this.prisma.expiryReminder.findMany({ where: { tenantId, kind }, select: { recordId: true, expiresOn: true, remindedOn: true } });
    if (done.some((d) => d.remindedOn.getTime() === today.getTime())) return 0;
    const key = (id: string, day: Date) => `${id}:${day.toISOString().slice(0, 10)}`;
    const known = new Set(done.map((d) => key(d.recordId, d.expiresOn)));
    const due = records.filter((r) => !known.has(key(r.id, r.expiresOn)));
    if (!due.length) return 0;

    const told = await this.tell(tenantId, kind, due, `expiry:${kind}:${due.map((r) => key(r.id, r.expiresOn)).sort().join()}`);
    // Nobody may see these records yet, or the notice could not be stored: they stay due.
    if (!told) return 0;
    // Stored after the notice. A stop in between repeats the same news, which `once` then drops.
    await this.prisma.expiryReminder.createMany({
      data: due.map((r) => ({ tenantId, kind, recordId: r.id, expiresOn: r.expiresOn, remindedOn: today })),
      skipDuplicates: true,
    });
    return due.length;
  }

  private tell(tenantId: string, kind: ReminderKind, due: ExpiringRecord[], once: string): Promise<number> {
    const { permission, type, email, one, many } = WORDING[kind];
    const first = showDay(due[0].expiresOn);
    return this.notifications.notifyTeam(tenantId, permission, {
      type, email, once,
      ...(due.length === 1
        ? { title: one.title, body: one.body(first), link: one.link(due[0].id) }
        : { title: many.title(due.length), body: many.body(LEAD_DAYS[kind], first), link: many.link }),
    });
  }
}
