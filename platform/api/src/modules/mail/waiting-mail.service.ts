import { Injectable, Logger, OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';
import { runWithDbContext } from '../../prisma/db-context';
import { PrismaService } from '../../prisma/prisma.service';
import { MailMessage, MailNotDeliveredError, MailService } from './mail.service';

export type WaitingMailKind = 'VERIFY_EMAIL' | 'PASSWORD_RESET' | 'NOTICE' | 'RECEIPT';

/** For the kinds a person has at most one of. */
const NO_REFERENCE = '00000000-0000-0000-0000-000000000000';

/** Builds the email at the moment it is sent, or null when it is no longer wanted. */
type Compose = (userId: string, reference: string) => Promise<MailMessage | null>;

const MINUTE = 60_000;
const PATIENT = { delays: [15_000, MINUTE, 3 * MINUTE, 7 * MINUTE, 30 * MINUTE, 120 * MINUTE, 360 * MINUTE], maxAge: 24 * 60 * MINUTE };
/** Waits between tries, and how old a request may be: nobody expects a reset link hours later. */
const LIMITS: Record<WaitingMailKind, { delays: number[]; maxAge: number }> = {
  PASSWORD_RESET: { delays: [15_000, MINUTE, 3 * MINUTE, 7 * MINUTE], maxAge: 30 * MINUTE },
  VERIFY_EMAIL: PATIENT,
  NOTICE: PATIENT,
  RECEIPT: PATIENT,
};
const EVERY_MS = 10_000;
const AT_ONCE = 5;
/** On shutdown, how long to wait for emails that are being sent. */
const FINISH_MS = 10_000;

interface Claimed {
  id: string;
  user_id: string;
  kind: WaitingMailKind;
  reference: string;
  attempts: number;
  age_ms: number;
}

/**
 * Emails that are sent after the request is answered. They wait in the database, so a restart loses
 * none. The row says only who gets which email: text and links are made when it is sent, and a one-time
 * link is stored nowhere (the database keeps its hash).
 *
 * One process at a time holds a row, and a sent email's row is deleted. Only a process that dies after
 * the mail server took the email and before the delete makes it go out twice; the newer link then works.
 */
@Injectable()
export class WaitingMailService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(WaitingMailService.name);
  private readonly composers = new Map<WaitingMailKind, Compose>();
  private timer?: NodeJS.Timeout;
  private running?: Promise<void>;
  private again = false;
  private stopping = false;

  constructor(
    private prisma: PrismaService,
    private mail: MailService,
  ) {}

  onApplicationBootstrap() {
    if (process.env.NODE_ENV === 'test') return;
    this.timer = setInterval(() => void this.drain(), EVERY_MS);
    this.timer.unref();
  }

  async onModuleDestroy() {
    this.stopping = true;
    clearInterval(this.timer);
    let limit: NodeJS.Timeout | undefined;
    await Promise.race([this.running, new Promise((resolve) => (limit = setTimeout(resolve, FINISH_MS)))]);
    clearTimeout(limit);
  }

  define(kind: WaitingMailKind, compose: Compose) {
    this.composers.set(kind, compose);
  }

  /** Asking again while one waits starts its tries over instead of adding a second email. */
  async add(kind: WaitingMailKind, userId: string, reference = NO_REFERENCE): Promise<void> {
    await this.prisma.$executeRaw`
      INSERT INTO core.waiting_emails AS w (user_id, kind, reference) VALUES (${userId}::uuid, ${kind}, ${reference}::uuid)
      ON CONFLICT (user_id, kind, reference) DO UPDATE
        SET requested_at = now(), attempts = 0, next_attempt_at = now(), locked_until = NULL, last_error = NULL, failed_at = NULL
        WHERE w.locked_until IS NULL OR w.locked_until <= now()`;
    void this.drain();
  }

  async remove(kind: WaitingMailKind, userId: string): Promise<void> {
    await this.prisma.waitingEmail.deleteMany({ where: { kind, userId } });
  }

  /** Sends everything that is due. Never throws. */
  drain(): Promise<void> {
    if (this.running) {
      this.again = true;
      return this.running;
    }
    // Outside the context of the request that asked: that request may be over before this is.
    this.running = runWithDbContext({}, async () => {
      do {
        this.again = false;
        await Promise.all(Array.from({ length: AT_ONCE }, () => this.lane()));
      } while (this.again && !this.stopping);
    })
      .catch((err: Error) => this.logger.error(`Waiting emails could not be read: ${err.name}`))
      .finally(() => (this.running = undefined));
    return this.running;
  }

  private async lane(): Promise<void> {
    while (!this.stopping && this.mail.status.configured) {
      const row = await this.claim();
      if (!row || !(await this.deliver(row))) return;
    }
  }

  /** Account emails go first: somebody sits waiting for those, and a reset is worthless after half an hour. */
  private async claim(): Promise<Claimed | undefined> {
    const [row] = await this.prisma.$queryRaw<Claimed[]>`
      UPDATE core.waiting_emails SET attempts = attempts + 1, locked_until = now() + interval '2 minutes'
       WHERE id = (SELECT id FROM core.waiting_emails
                    WHERE failed_at IS NULL AND next_attempt_at <= now() AND (locked_until IS NULL OR locked_until <= now())
                    ORDER BY kind IN ('NOTICE', 'RECEIPT'), next_attempt_at LIMIT 1 FOR UPDATE SKIP LOCKED)
      RETURNING id, user_id, kind, reference, attempts, (extract(epoch FROM now() - requested_at) * 1000)::float8 AS age_ms`;
    return row;
  }

  /** False when the mail server is down: the rest waits for the next round instead of failing one by one. */
  private async deliver(row: Claimed): Promise<boolean> {
    const { delays, maxAge } = LIMITS[row.kind];
    // `attempts` tells this try from a later one by another process, should this one have lost the row.
    const mine = { id: row.id, attempts: row.attempts };
    let reason = 'too old, or interrupted at the last try';
    let refused = false;
    if (row.attempts <= delays.length + 1 && row.age_ms <= maxAge) {
      try {
        const message = await this.composers.get(row.kind)!(row.user_id, row.reference);
        if (message) await this.mail.send(message);
        await this.prisma.waitingEmail.deleteMany({ where: mine });
        return true;
      } catch (err) {
        refused = err instanceof MailNotDeliveredError && err.permanent;
        reason = err instanceof MailNotDeliveredError ? err.message : (err as Error).name;
      }
      const delay = delays[row.attempts - 1];
      if (!refused && delay !== undefined && row.age_ms + delay <= maxAge) {
        await this.prisma.waitingEmail.updateMany({
          where: mine,
          data: { nextAttemptAt: new Date(Date.now() + delay), lockedUntil: null, lastError: reason },
        });
        return this.mail.canDeliver;
      }
    }
    await this.prisma.waitingEmail.updateMany({ where: mine, data: { failedAt: new Date(), lockedUntil: null, lastError: reason } });
    await this.prisma.waitingEmail.deleteMany({ where: { failedAt: { lt: new Date(Date.now() - 30 * 24 * 60 * MINUTE) } } });
    // A refused address is the person's typo, not a fault of ours to be alerted about.
    this.logger[refused ? 'warn' : 'error'](`Gave up on an email (${row.kind}) after ${row.attempts} attempt(s): ${reason}`);
    return true;
  }
}
