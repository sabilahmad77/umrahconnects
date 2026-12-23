import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { api, createTestApp, TestContext } from './app';
import { Actor, bearer, buildWorld, World } from './fixtures';
import { saudiToday } from '../src/common/dates';
import { NotificationsService } from '../src/modules/notifications/notifications.service';
import { ExpiryRemindersService } from '../src/modules/reminders/expiry-reminders.service';

/**
 * Staff who may open a record hear once that its passport, visa or driver licence runs out soon.
 */
type Method = 'get' | 'post' | 'put' | 'delete';
const uniq = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
const DAY = 86_400_000;
const day = (n: number) => new Date(saudiToday().getTime() + n * DAY);
const text = (n: number) => day(n).toISOString().slice(0, 10);

describe('reminders before something expires', () => {
  let ctx: TestContext;
  let w: World;
  let start: Date;
  let mailsBefore: number;

  const ok = async (a: Actor, method: Method, path: string, body?: object) => {
    const req = ctx.http()[method](api(path)).set(bearer(a));
    const res = await (body ? req.send(body) : req);
    if (res.status >= 300) throw new Error(`${a.email} ${method} ${path} -> ${res.status} ${JSON.stringify(res.body)}`);
    return res.body.data;
  };
  /** Runs the job as it runs `n` days from now. */
  const run = (n = 0) => ctx.app.get(ExpiryRemindersService).run(new Date(day(n).getTime() + 9 * 3_600_000));
  const inbox = async (a: Actor) =>
    (await ctx.prisma.notification.findMany({ where: { recipientId: a.id, createdAt: { gte: start } }, orderBy: { createdAt: 'asc' } })).map((n) => `${n.title} → ${n.link}`);
  const mails = (a: Actor) => ctx.mails.slice(mailsBefore).filter((m) => m.to === a.email);
  const traveler = (op: Actor, passportExpiry?: string, extra: object = {}) =>
    ok(op, 'post', '/pilgrims', { firstName: 'Amina', lastName: 'Rahman', passportNumber: `EXP${uniq()}`.toUpperCase(), passportExpiry, ...extra });
  const visa = async (expiresAt: Date | null, extra: object = {}) =>
    ctx.prisma.visaApplication.create({ data: { tenantId: w.tenants.opA, regulatorySystem: 'NUSUK_MASAR', status: 'APPROVED', applicantName: 'Bilal Hassan', expiresAt, ...extra } });

  beforeAll(async () => {
    ctx = await createTestApp();
    w = await buildWorld(ctx);
  });
  beforeEach(async () => {
    // Every test starts with nothing due and nothing said.
    await ctx.prisma.expiryReminder.deleteMany({});
    await ctx.prisma.pilgrim.updateMany({ data: { passportExpiry: null } });
    await ctx.prisma.visaApplication.updateMany({ data: { expiresAt: null } });
    await ctx.prisma.driver.updateMany({ data: { licenseExpiry: null } });
    await new Promise((resolve) => setTimeout(resolve, 5));
    start = new Date();
    mailsBefore = ctx.mails.length;
  });
  afterAll(async () => ctx?.close());

  it('one passport: the staff who may open the record get one notice and one email, and nobody else hears of it', async () => {
    const p = await traveler(w.opA, text(100));
    await traveler(w.opA, text(181));
    await traveler(w.opA, text(-1));
    await traveler(w.opA);
    expect(await run()).toBe(1);
    const line = `A traveler’s passport expires soon → /pilgrims/${p.id}`;
    expect([await inbox(w.opA), await inbox(w.staffA)]).toEqual([[line], [line]]);
    for (const other of [w.financeA, w.opB, w.hotelA, w.travelerA]) expect(await inbox(other), other.email).toEqual([]);
    expect(mails(w.opA).map((m) => m.subject)).toEqual(['A passport expires soon']);
    expect(mails(w.opA)[0].text).toContain(`/pilgrims/${p.id}`);
    // Neither the email nor the notice names the traveler, the document or the day in the email.
    const [notice] = await ctx.prisma.notification.findMany({ where: { recipientId: w.opA.id, createdAt: { gte: start } } });
    expect(JSON.stringify(notice) + mails(w.opA)[0].text).not.toMatch(new RegExp(`Amina|Rahman|${p.passportNumber}`));
    expect(mails(w.opA)[0].text).not.toMatch(new RegExp(`${day(100).getUTCFullYear()}`));
  });

  it('is said once per record and date: not again on any later run, but again for a new date', async () => {
    const p = await traveler(w.opA, text(100));
    expect([await run(), await run(), await run(1), await run(60)]).toEqual([1, 0, 0, 0]);
    await ok(w.opA, 'put', `/pilgrims/${p.id}`, { passportExpiry: text(90) });
    expect([await run(61), await run(62)]).toEqual([1, 0]);
    // Back to the first date: that one was announced already.
    await ok(w.opA, 'put', `/pilgrims/${p.id}`, { passportExpiry: text(100) });
    expect(await run(63)).toBe(0);
    expect(await inbox(w.opA)).toHaveLength(2);
    // Renewed for years, then nearly over again.
    await ok(w.opA, 'put', `/pilgrims/${p.id}`, { passportExpiry: text(1000) });
    expect([await run(64), await run(819), await run(820)]).toEqual([0, 0, 1]);
    // What has passed leaves no trace.
    await run(1001);
    expect(await ctx.prisma.expiryReminder.count()).toBe(0);
  });

  it('many at once are one notice and one email a day, which open a list of exactly those records', async () => {
    const soon = [await traveler(w.opA, text(170)), await traveler(w.opA, text(20)), await traveler(w.opA, text(0)), await traveler(w.opA, text(180))];
    await traveler(w.opA, text(181));
    await traveler(w.opB, text(20));
    expect(await run()).toBe(5);
    expect(await inbox(w.staffA)).toEqual(['4 travelers’ passports expire soon → /pilgrims?expiring=1']);
    expect(mails(w.staffA)).toHaveLength(1);
    const list = await ok(w.staffA, 'get', '/pilgrims?expiring=true');
    expect([list.total, list.items.map((i: any) => i.id)]).toEqual([4, [soon[2].id, soon[1].id, soon[0].id, soon[3].id]]);
    expect((await ok(w.staffA, 'get', '/pilgrims?expiring=true&page=2&limit=3')).items.map((i: any) => i.id)).toEqual([soon[3].id]);
    // One more on the same day waits for the next morning.
    const later = await traveler(w.opA, text(30));
    expect(await run()).toBe(0);
    expect(await run(1)).toBe(2);
    expect((await inbox(w.staffA))[1]).toBe('2 travelers’ passports expire soon → /pilgrims?expiring=1');
    expect(later.id).toBeTruthy();
  });

  it('visas: only approved ones, within 30 days, of travelers who still travel', async () => {
    const p = await traveler(w.opA);
    const home = await traveler(w.opA);
    await ctx.prisma.pilgrim.update({ where: { id: home.id }, data: { status: 'RETURNED' } });
    const due = [await visa(day(30)), await visa(day(3), { pilgrimId: p.id })];
    await visa(day(31));
    await visa(day(5), { status: 'CANCELLED' });
    await visa(day(5), { pilgrimId: home.id });
    expect(await run()).toBe(2);
    expect(await inbox(w.staffA)).toEqual(['2 visas expire soon → /compliance?expiring=1']);
    expect(await inbox(w.financeA)).toEqual([]);
    expect((await ok(w.staffA, 'get', '/compliance/visas?expiring=true')).items.map((v: any) => v.id)).toEqual([due[1].id, due[0].id]);
  });

  it('driver licences reach those who may see the drivers, and not for a driver no longer in use', async () => {
    const driver = (n: number, isActive = true) =>
      ctx.prisma.driver.create({ data: { tenantId: w.tenants.transportA, firstName: 'Omar', lastName: 'Driver', phone: '+966500000000', licenseNumber: 'LIC-SECRET', licenseExpiry: day(n), isActive } });
    const d = await driver(10);
    await driver(10, false);
    await driver(31);
    expect(await run()).toBe(1);
    expect(await inbox(w.transportA)).toEqual([`A driver’s licence expires soon → /transport/drivers/${d.id}`]);
    expect(await inbox(w.opA)).toEqual([]);
    expect(mails(w.transportA)[0].text).not.toMatch(/Omar|LIC-SECRET/);
    expect((await ok(w.transportA, 'get', '/transport/drivers?expiring=true')).items.map((i: any) => i.id)).toEqual([d.id]);
  });

  it('archived travelers and those home again are left out', async () => {
    const [archived, home] = [await traveler(w.opA, text(10)), await traveler(w.opA, text(10))];
    await ok(w.opA, 'delete', `/pilgrims/${archived.id}`);
    await ctx.prisma.pilgrim.update({ where: { id: home.id }, data: { status: 'RETURNED' } });
    expect(await run()).toBe(0);
    expect((await ok(w.opA, 'get', '/pilgrims?expiring=true')).total).toBe(0);
  });

  it('a suspended organization hears nothing until it is active again', async () => {
    await traveler(w.opA, text(10));
    await ctx.prisma.tenant.update({ where: { id: w.tenants.opA }, data: { status: 'SUSPENDED' } });
    try {
      expect(await run()).toBe(0);
    } finally {
      await ctx.prisma.tenant.update({ where: { id: w.tenants.opA }, data: { status: 'ACTIVE' } });
    }
    expect(await run()).toBe(1);
  });

  it('two servers at the same moment send one notice, and a notice that could not be stored is tried again', async () => {
    await traveler(w.opA, text(10));
    await Promise.all([run(), run(), run()]);
    expect(await inbox(w.opA)).toHaveLength(1);
    expect(mails(w.opA)).toHaveLength(1);

    await traveler(w.opB, text(10));
    const service = ctx.app.get(NotificationsService);
    const fire = service.fire;
    service.fire = async () => { throw new Error('database gone'); };
    try {
      expect(await run()).toBe(0);
    } finally {
      service.fire = fire;
    }
    expect(await run()).toBe(1);
    expect(await inbox(w.opB)).toHaveLength(1);
  });

  it('whoever switched visa notices off gets neither the notice nor the email', async () => {
    await ok(w.staffA, 'put', '/users/me/preferences', { notifications: { inApp: { visa: false } } });
    await traveler(w.opA, text(10));
    await run();
    await ctx.prisma.userPreference.deleteMany({ where: { userId: w.staffA.id } });
    expect([await inbox(w.staffA), mails(w.staffA).length, (await inbox(w.opA)).length]).toEqual([[], 0, 1]);
  });
});
