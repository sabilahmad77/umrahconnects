import { randomUUID } from 'crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { api, createTestApp, TestContext } from './app';
import { Actor, bearer, buildWorld, World } from './fixtures';

/**
 * What an endpoint accepts is what it stores: values are checked before the database sees
 * them, nothing is accepted and dropped, and two people acting at once cannot both win.
 */

const uniq = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
type Method = 'get' | 'post' | 'put' | 'delete';

describe('input checks, stored fields and concurrent changes', () => {
  let ctx: TestContext;
  let w: World;

  const call = (a: Actor, method: Method, path: string, body?: Record<string, unknown>) => {
    const req = ctx.http()[method](api(path)).set(bearer(a));
    return body !== undefined ? req.send(body) : req;
  };
  const ok = async (a: Actor, method: Method, path: string, body?: Record<string, unknown>) => {
    const res = await call(a, method, path, body);
    if (res.status >= 300) throw new Error(`${a.email} ${method.toUpperCase()} ${path} → ${res.status} ${JSON.stringify(res.body)}`);
    return res.body.data;
  };
  const status = async (a: Actor, method: Method, path: string, body?: Record<string, unknown>) =>
    (await call(a, method, path, body)).status;
  const enrolled = async (id: string) => (await ctx.prisma.tripGroup.findUniqueOrThrow({ where: { id } })).enrolledCount;

  beforeAll(async () => {
    ctx = await createTestApp();
    w = await buildWorld(ctx);
  });
  afterAll(async () => { await ctx.close(); });

  describe('values', () => {
    it('answers unstorable text with a 400 that names the field', async () => {
      const res = await call(w.opA, 'post', '/pilgrims', { firstName: 'A\u0000', lastName: 'B' });
      expect([res.status, res.body.error.message]).toEqual([400, 'firstName contains characters that cannot be stored']);
      expect(await status(w.opA, 'get', '/pilgrims?search=%00')).toBe(400);
    });

    it('refuses numbers and pages outside their range', async () => {
      const pkg = { name: `P ${uniq()}`, type: 'UMRAH', priceAdult: 10 };
      expect(await status(w.opA, 'post', '/packages', { ...pkg, durationDays: 99999999999 })).toBe(400);
      expect(await status(w.opA, 'post', '/packages', { ...pkg, maxCapacity: 99999999999 })).toBe(400);
      for (const q of ['page=0', 'page=-1', 'limit=101', 'limit=-5', 'status=NOPE']) {
        expect(await status(w.opA, 'get', `/groups?${q}`), q).toBe(400);
      }
      expect(await status(w.opA, 'get', '/pilgrims?limit=101')).toBe(400);
      expect(await status(w.opA, 'get', '/compliance/visas/documents?status=NOPE')).toBe(400);
    });

    it('accepts only web links and server paths as links', async () => {
      const p = await ok(w.opA, 'post', '/pilgrims', { firstName: 'Link', lastName: 'Probe' });
      const doc = (fileUrl: string) => status(w.opA, 'post', `/pilgrims/${p.id}/documents`, { type: 'PASSPORT', fileUrl, fileName: 'p.pdf' });
      expect(await doc('javascript:alert(1)')).toBe(400);
      expect(await doc('//elsewhere.test/p.pdf')).toBe(400);
      expect(await doc('https://files.test/p.pdf')).toBe(201);
      expect(await doc('/uploads/p.pdf')).toBe(201);
      expect(await status(w.opA, 'post', '/groups', { name: 'x', coverUrl: 'javascript:alert(1)' })).toBe(400);
      expect(await status(w.travelerA, 'put', '/social/accounts/me', { avatarUrl: 'data:text/html,x' })).toBe(400);
      expect(await status(w.travelerA, 'put', '/social/accounts/me', { avatarUrl: '' })).toBe(200);
    });

    it('does not empty a required marketplace field', async () => {
      const vendor = await ok(w.hotelA, 'post', '/marketplace/vendors', { name: `V ${uniq()}`, type: 'HOTEL' });
      expect(await status(w.hotelA, 'put', `/marketplace/vendors/${vendor.id}`, { name: null })).toBe(400);
    });
  });

  describe('what is accepted is stored', () => {
    it('lets everyone who has a profile page save it, also without posting rights', async () => {
      const saved = await ok(w.financeA, 'put', '/social/accounts/me', { headline: 'Accounts' });
      expect(saved.headline).toBe('Accounts');
    });

    it('saves, shows and clears the profile headline', async () => {
      const headline = `Guide ${uniq()}`;
      await ok(w.travelerA, 'put', '/social/accounts/me', { headline: `  ${headline} `, profileVisibility: 'PUBLIC' });
      expect((await ok(w.travelerA, 'get', '/social/accounts/me')).headline).toBe(headline);
      const post = await ok(w.travelerA, 'post', '/social/posts', { body: `Headline ${uniq()}`, visibility: 'PUBLIC' });
      const seenBy = async (a: Actor) =>
        (await ok(a, 'get', '/social/feed?limit=100')).items.find((x: any) => x.id === post.id).author;
      const author = await seenBy(w.travelerB);
      expect(author.headline).toBe(headline);
      expect(author).not.toHaveProperty('profileVisibility');

      // "My connections" and "Only me" close the profile, so others stop seeing the headline.
      await ok(w.travelerA, 'put', '/social/accounts/me', { profileVisibility: 'CONNECTIONS', bio: 'A bio', city: 'Doha' });
      expect((await seenBy(w.travelerB)).headline).toBeNull();
      expect((await seenBy(w.travelerA)).headline).toBe(headline);
      const me = await ok(w.travelerA, 'get', '/social/accounts/me');
      const found = async (a: Actor) =>
        (await ok(a, 'get', `/social/discover/people?limit=50&search=${encodeURIComponent(me.displayName)}`)).find((p: any) => p.id === me.id);
      expect(await found(w.financeA)).toMatchObject({ displayName: me.displayName, headline: null, bio: null, city: null });
      await ok(w.travelerA, 'put', '/social/accounts/me', { profileVisibility: 'PUBLIC' });
      expect(await found(w.financeA)).toMatchObject({ headline, bio: 'A bio', city: 'Doha' });

      await ok(w.travelerA, 'put', '/social/accounts/me', { headline: '' });
      expect((await ok(w.travelerA, 'get', '/social/accounts/me')).headline).toBeNull();
    });

    it('refuses a birth date in the future and a passport number already in use', async () => {
      const save = (body: object, who = w.opA) => call(who, 'post', '/pilgrims', { firstName: 'Pass', lastName: 'Port', ...body });
      expect((await save({ dateOfBirth: '2090-01-01' })).status).toBe(400);
      const number = `P_${uniq()}`;
      const first = await save({ passportNumber: number, dateOfBirth: '1980-05-01' });
      expect(first.status).toBe(201);
      const again = await save({ passportNumber: ` ${number.toLowerCase()} ` });
      expect(again.status).toBe(409);
      expect(again.body.error.message).toContain('Pass Port');
      // "_" is part of the number, not a wildcard; another organization is separate.
      expect((await save({ passportNumber: number.replace('_', 'X') })).status).toBe(201);
      expect((await save({ passportNumber: number }, w.opB)).status).toBe(201);
      const other = await ok(w.opA, 'post', '/pilgrims', { firstName: 'No', lastName: 'Passport' });
      expect((await call(w.opA, 'put', `/pilgrims/${other.id}`, { passportNumber: number })).status).toBe(409);
      expect((await call(w.opA, 'put', `/pilgrims/${other.id}`, { dateOfBirth: '2090-01-01' })).status).toBe(400);
      expect((await call(w.opA, 'put', `/pilgrims/${first.body.data.id}`, { passportNumber: number, notes: 'Same number' })).status).toBe(200);
    });

    it('stores every traveler detail it is given and invents none', async () => {
      const bare = await ok(w.opA, 'post', '/pilgrims', { firstName: 'Only', lastName: 'Names' });
      expect(await ok(w.opA, 'get', `/pilgrims/${bare.id}`)).toMatchObject({ gender: null, nationality: null, dateOfBirth: null, country: null });

      const mahram = await ok(w.opA, 'post', '/pilgrims', { firstName: 'Mah', lastName: 'Ram' });
      const foreign = await ok(w.opB, 'post', '/pilgrims', { firstName: 'Other', lastName: 'Org' });
      await ok(w.opA, 'put', `/pilgrims/${bare.id}`, {
        gender: 'FEMALE', nationality: 'pk', address: '1 Road', dateOfBirth: '1980-02-03', passportExpiry: '2030-01-01', mahramId: mahram.id,
      });
      expect(await ok(w.opA, 'get', `/pilgrims/${bare.id}`)).toMatchObject({
        gender: 'FEMALE', nationality: 'PK', address: '1 Road', mahramId: mahram.id,
      });
      expect(await status(w.opA, 'put', `/pilgrims/${bare.id}`, { mahramId: foreign.id })).toBe(404);
      expect(await status(w.opA, 'put', `/pilgrims/${bare.id}`, { mahramId: bare.id })).toBe(400);
      await ok(w.opA, 'put', `/pilgrims/${bare.id}`, { passportExpiry: null, dateOfBirth: null, mahramId: null });
      expect(await ok(w.opA, 'get', `/pilgrims/${bare.id}`)).toMatchObject({ passportExpiry: null, dateOfBirth: null, mahramId: null });
    });

    it('asks for a missing nationality before a visa is submitted', async () => {
      const p = await ok(w.opA, 'post', '/pilgrims', { firstName: 'No', lastName: 'Country', passportNumber: `N${uniq()}` });
      const visa = await ok(w.opA, 'post', '/compliance/visas', { pilgrimId: p.id, visaType: 'UMRAH' });
      const res = await call(w.opA, 'put', `/compliance/visas/${visa.id}/submit`, {});
      expect([res.status, res.body.error.message]).toEqual([400, expect.stringContaining('the nationality')]);
    });

    it('stores a package description, dates and inclusions, and refuses what has no place', async () => {
      const body = { name: `Pack ${uniq()}`, type: 'UMRAH', priceAdult: 10 };
      const pkg = await ok(w.opA, 'post', '/packages', {
        ...body, description: 'Ten nights', departureDate: '2027-03-01', returnDate: '2027-03-10', inclusions: ['Visa'], exclusions: ['Flights'],
      });
      expect(pkg).toMatchObject({ description: 'Ten nights', includes: { inclusions: ['Visa'], exclusions: ['Flights'] } });
      expect(String(pkg.departureDate)).toContain('2027-03-01');
      const changed = await ok(w.opA, 'put', `/packages/${pkg.id}`, { inclusions: ['Visa', 'Hotel'] });
      expect(changed.includes).toEqual({ inclusions: ['Visa', 'Hotel'], exclusions: ['Flights'] });
      expect(await status(w.opA, 'put', `/packages/${pkg.id}`, { returnDate: '2027-02-01' })).toBe(400);
      expect(await status(w.opA, 'post', '/packages', { ...body, priceChild: 5 })).toBe(400);
    });

    it('filters bookings by departure date', async () => {
      const make = (departureDate: string) => ok(w.opA, 'post', '/bookings', { departureDate, returnDate: '2031-12-01' });
      const [early, late] = [await make('2031-01-10'), await make('2031-06-10')];
      const ids = (await ok(w.opA, 'get', '/bookings?dateFrom=2031-01-10&dateTo=2031-02-01&limit=100')).items.map((b: any) => b.id);
      expect(ids).toContain(early.id);
      expect(ids).not.toContain(late.id);
    });

    it('stores a changed lead guide of the same organization only', async () => {
      const g = await ok(w.opA, 'post', '/groups', { name: `Lead ${uniq()}` });
      expect((await ok(w.opA, 'put', `/groups/${g.id}`, { leadGuideId: w.staffA.id })).leadGuideId).toBe(w.staffA.id);
      expect(await status(w.opA, 'put', `/groups/${g.id}`, { leadGuideId: w.opB.id })).toBe(404);
    });
  });

  describe('visa documents', () => {
    it('never records a review nobody made', async () => {
      const visa = await ok(w.staffA, 'post', '/compliance/visas', {
        applicantName: 'Doc Probe',
        documents: [{ name: 'Passport', status: 'VERIFIED', url: 'https://files.test/p.pdf' }, { name: 'Photo', status: 'VERIFIED' }],
      });
      const docs = await ok(w.staffA, 'get', `/compliance/visas/${visa.id}/documents`);
      const byName = Object.fromEntries(docs.map((d: any) => [d.name, d]));
      expect([byName.Passport.status, byName.Photo.status]).toEqual(['RECEIVED', 'MISSING']);

      const path = `/compliance/visas/${visa.id}/documents/${byName.Passport.id}`;
      await ok(w.opA, 'put', `${path}/verify`, {});
      expect((await ok(w.staffA, 'put', path, { notes: 'same date' })).status).toBe('VERIFIED');
      expect(await ok(w.staffA, 'put', path, { expiresAt: '2035-01-01' })).toMatchObject({ status: 'RECEIVED', verifiedAt: null, verifiedBy: null });
    });
  });

  describe('group places', () => {
    it('moves a booking\'s place with it, whichever screen moves it', async () => {
      const [g1, g2] = [await ok(w.opA, 'post', '/groups', { name: 'One' }), await ok(w.opA, 'post', '/groups', { name: 'Two' })];
      const b = await ok(w.opA, 'post', '/bookings', {});
      await ok(w.opA, 'put', `/bookings/${b.id}/assign-group`, { groupId: g1.id });
      await ok(w.opA, 'put', `/bookings/${b.id}/assign-group`, { groupId: g1.id });
      expect([await enrolled(g1.id), await enrolled(g2.id)]).toEqual([1, 0]);
      await ok(w.opA, 'post', `/groups/${g2.id}/pilgrims`, { bookingId: b.id });
      expect([await enrolled(g1.id), await enrolled(g2.id)]).toEqual([0, 1]);
      await ok(w.opA, 'put', `/bookings/${b.id}/assign-group`, { groupId: null });
      expect([await enrolled(g1.id), await enrolled(g2.id)]).toEqual([0, 0]);
    });

    it('gives the last place to one person, by link or by invitation', async () => {
      const g = await ok(w.opA, 'post', '/groups', { name: `Last ${uniq()}`, visibility: 'PUBLIC', capacity: 1 });
      const invite = await ok(w.opA, 'post', `/groups/${g.id}/invites`, { inviteeEmail: w.financeA.email });
      const results = await Promise.all([w.travelerA, w.travelerB].map((a) => status(a, 'post', `/groups/${g.id}/join`, {})));
      expect(results.sort()).toEqual([201, 409]);
      expect(await status(w.financeA, 'post', `/groups/invites/${invite.id}/respond`, { accept: true })).toBe(409);
      // Nothing was saved, so the invitation can still be accepted once there is room.
      expect((await ctx.prisma.groupInvite.findUniqueOrThrow({ where: { id: invite.id } })).status).toBe('PENDING');
      expect([await enrolled(g.id), await ctx.prisma.groupMember.count({ where: { groupId: g.id, role: 'MEMBER' } })]).toEqual([1, 1]);
      await ok(w.opA, 'put', `/groups/${g.id}`, { capacity: 2 });
      expect(await status(w.financeA, 'post', `/groups/invites/${invite.id}/respond`, { accept: true })).toBeLessThan(300);
      expect(await enrolled(g.id)).toBe(2);
    });

    it('lets nobody join a trip that is over', async () => {
      const g = await ok(w.opA, 'post', '/groups', { name: `Over ${uniq()}`, visibility: 'PUBLIC', status: 'COMPLETED' });
      expect(await status(w.travelerA, 'post', `/groups/${g.id}/join`, {})).toBe(409);
      expect(await ctx.prisma.groupMember.count({ where: { groupId: g.id, userId: w.travelerA.id } })).toBe(0);
    });

    it('leaves the groups of a suspended organization out of the directory', async () => {
      const tenant = await ctx.prisma.tenant.create({
        data: { type: 'OPERATOR', name: `Closed ${uniq()}`, slug: `closed-${uniq()}`, email: `closed-${uniq()}@x.test`, country: 'SA', status: 'ACTIVE' },
      });
      const name = `Directory ${uniq()}`;
      await ctx.prisma.tripGroup.create({ data: { tenantId: tenant.id, name, visibility: 'PUBLIC', capacity: 5 } });
      const listed = async () => (await ok(w.travelerA, 'get', `/groups/public?search=${encodeURIComponent(name)}`)).total;
      expect(await listed()).toBe(1);
      await ctx.prisma.tenant.update({ where: { id: tenant.id }, data: { status: 'SUSPENDED' } });
      expect(await listed()).toBe(0);
    });
  });

  it('keeps a cancelled booking as it was', async () => {
    const b = await ok(w.opA, 'post', '/bookings', {});
    const p = await ok(w.opA, 'post', '/pilgrims', { firstName: 'Late', lastName: 'Comer' });
    const g = await ok(w.opA, 'post', '/groups', { name: 'Late group' });
    await ok(w.opA, 'post', `/bookings/${b.id}/cancel`, { reason: 'probe' });
    expect(await status(w.opA, 'post', `/bookings/${b.id}/pilgrims`, { pilgrimId: p.id })).toBe(409);
    expect(await status(w.opA, 'post', `/pilgrims/${p.id}/bookings`, { bookingId: b.id })).toBe(409);
    expect(await status(w.opA, 'put', `/bookings/${b.id}/assign-group`, { groupId: g.id })).toBe(409);
    expect(await status(w.opA, 'put', `/bookings/${b.id}`, { departureDate: '2031-01-01' })).toBe(409);
    await ok(w.opA, 'put', `/bookings/${b.id}`, { notes: 'called the traveler' });
  });

  it('accepts one of two offers, and does not close a request with an accepted offer', async () => {
    const request = await ctx.prisma.marketplaceRequest.create({
      data: { tenantId: w.travelerA.tenantId, travelerId: w.travelerA.id, serviceType: 'HOTEL', title: `Req ${uniq()}` },
    });
    const offers = await Promise.all([w.hotelA, w.hotelB].map((a) =>
      ctx.prisma.requestOffer.create({ data: { requestId: request.id, providerId: a.id, title: 'Offer', priceCents: BigInt(100) } })));
    const results = await Promise.all(offers.map((o) => status(w.travelerA, 'post', `/marketplace/requests/${request.id}/offers/${o.id}/accept`, {})));
    expect(results.filter((s) => s < 300)).toHaveLength(1);
    expect(await ctx.prisma.requestOffer.count({ where: { requestId: request.id, status: 'ACCEPTED' } })).toBe(1);
    expect(await status(w.travelerA, 'post', `/marketplace/requests/${request.id}/close`, {})).toBe(409);
    expect((await ctx.prisma.marketplaceRequest.findUniqueOrThrow({ where: { id: request.id } })).status).toBe('FULFILLED');
  });

  it('does not show a stranger part of an email address as a name', async () => {
    const local = `private-${uniq()}`;
    const user = await ctx.prisma.user.create({
      data: { tenantId: w.travelerB.tenantId, email: `${local}@mail.test`, passwordHash: randomUUID(), firstName: 'P', lastName: 'Q', status: 'ACTIVE', emailVerifiedAt: new Date() },
    });
    await ok(w.travelerA, 'post', '/connections/request', { recipientId: user.id });
    const mine = await call(w.travelerA, 'get', '/connections/outgoing');
    expect(mine.status).toBe(200);
    expect(JSON.stringify(mine.body)).toContain(user.id);
    expect(JSON.stringify(mine.body)).not.toContain(local);
  });

  it('exports names typed by outsiders as text', async () => {
    const name = `=HYPERLINK("x")${uniq()}`;
    await ctx.prisma.tenant.create({ data: { type: 'OPERATOR', name, slug: `csv-${uniq()}`, email: `csv-${uniq()}@x.test`, country: 'SA', status: 'ACTIVE' } });
    const res = await call(w.superAdmin, 'get', '/admin/tenants/export');
    expect(res.status).toBe(200);
    expect(res.text).toContain(`"'=HYPERLINK(""x"")`);
  });
});
