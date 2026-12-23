import type { Prisma, PrismaClient } from '@prisma/client';

/**
 * Records of an organization that run out soon. The lists filter by it (`expiring=true`) and the
 * reminders announce it, so a reminder never points at a list that shows something else.
 *
 * The lead times are only when staff are reminded. They say nothing about what a country, an
 * airline or a visa requires.
 */
export const REMINDER_KINDS = ['PASSPORT', 'VISA', 'LICENCE'] as const;
export type ReminderKind = (typeof REMINDER_KINDS)[number];

export const LEAD_DAYS: Record<ReminderKind, number> = { PASSPORT: 180, VISA: 30, LICENCE: 30 };

export interface ExpiringRecord {
  id: string;
  /** The stored calendar day. */
  expiresOn: Date;
}

/** Whoever came home or cancelled needs no reminder, and an archived record is out of use. */
const TRAVELS: Prisma.PilgrimWhereInput = { deletedAt: null, erasedAt: null, status: { notIn: ['RETURNED', 'CANCELLED'] } };

/** From `today` to the end of the lead time, the earliest first. What already ran out is not included. */
export async function expiringRecords(
  db: Pick<PrismaClient, 'pilgrim' | 'visaApplication' | 'driver'>, kind: ReminderKind, tenantId: string, today: Date,
): Promise<ExpiringRecord[]> {
  const range = { gte: today, lte: new Date(today.getTime() + LEAD_DAYS[kind] * 86_400_000) };
  if (kind === 'PASSPORT') {
    const rows = await db.pilgrim.findMany({
      where: { ...TRAVELS, tenantId, passportExpiry: range },
      select: { id: true, passportExpiry: true },
      orderBy: [{ passportExpiry: 'asc' }, { id: 'asc' }],
    });
    return rows.map((r) => ({ id: r.id, expiresOn: r.passportExpiry! }));
  }
  if (kind === 'LICENCE') {
    const rows = await db.driver.findMany({
      where: { tenantId, isActive: true, licenseExpiry: range },
      select: { id: true, licenseExpiry: true },
      orderBy: [{ licenseExpiry: 'asc' }, { id: 'asc' }],
    });
    return rows.map((r) => ({ id: r.id, expiresOn: r.licenseExpiry! }));
  }
  const visas = await db.visaApplication.findMany({
    where: { tenantId, status: 'APPROVED', expiresAt: range },
    select: { id: true, expiresAt: true, pilgrimId: true },
    orderBy: [{ expiresAt: 'asc' }, { id: 'asc' }],
  });
  const named = visas.map((v) => v.pilgrimId).filter((id): id is string => !!id);
  const travels = new Set(
    named.length ? (await db.pilgrim.findMany({ where: { ...TRAVELS, tenantId, id: { in: named } }, select: { id: true } })).map((p) => p.id) : [],
  );
  return visas.filter((v) => !v.pilgrimId || travels.has(v.pilgrimId)).map((v) => ({ id: v.id, expiresOn: v.expiresAt! }));
}
