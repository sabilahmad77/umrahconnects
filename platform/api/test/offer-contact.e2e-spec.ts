import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { api, createTestApp, TestContext } from './app';
import { Actor, bearer, buildWorld, World } from './fixtures';

/**
 * Once an offer is accepted, the requester and that provider see how to reach each other, and nobody else does.
 * Every case that must show nothing also looks for the details in the whole answer, not only in `contact`.
 */
const uniq = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;

describe('contact details after an accepted offer', () => {
  let ctx: TestContext;
  let w: World;
  let vendor: { id: string; name: string };
  const deskPhone = '+966112223344';
  const deskEmail = `desk-${uniq()}@example.test`;
  const travelerPhone = `+9665${Date.now().toString().slice(-8)}`;

  const call = (a: Actor, method: 'get' | 'post', path: string, body?: Record<string, unknown>) => {
    const req = ctx.http()[method](api(path)).set(bearer(a));
    return body ? req.send(body) : req;
  };
  const ok = async (a: Actor, method: 'get' | 'post', path: string, body?: Record<string, unknown>) => {
    const res = await call(a, method, path, body);
    if (res.status >= 300) throw new Error(`${method} ${path} → ${res.status} ${JSON.stringify(res.body)}`);
    return res.body.data;
  };
  const offered = async (serviceType = 'HOTEL') => {
    const req = await ok(w.travelerA, 'post', '/marketplace/requests', { serviceType, title: `Contact ${uniq()}`, travelers: 2 });
    const provider = serviceType === 'TRANSPORT' ? w.transportA : w.hotelA;
    const offer = await ok(provider, 'post', `/marketplace/requests/${req.id}/offers`, { priceCents: 20_000, ...(serviceType === 'HOTEL' ? { vendorId: vendor.id } : {}) });
    return { id: req.id as string, offerId: offer.id as string };
  };
  const accepted = async (serviceType = 'HOTEL', body: Record<string, unknown> = { shareContact: true }) => {
    const r = await offered(serviceType);
    await ok(w.travelerA, 'post', `/marketplace/requests/${r.id}/offers/${r.offerId}/accept`, body);
    return r;
  };
  const view = (a: Actor, id: string) => ok(a, 'get', `/marketplace/requests/${id}`);
  const holdsDetails = (answer: unknown) => [deskPhone, deskEmail, travelerPhone, w.travelerA.email].filter((v) => JSON.stringify(answer).includes(v));
  const expectHidden = async (id: string) => {
    for (const side of [w.travelerA, w.hotelA]) {
      const seen = await view(side, id);
      expect(seen.contact).toBeUndefined();
      expect(holdsDetails(seen)).toEqual([]);
    }
  };

  beforeAll(async () => {
    ctx = await createTestApp();
    w = await buildWorld(ctx);
    await ctx.prisma.user.update({ where: { id: w.travelerA.id }, data: { phone: travelerPhone } });
    vendor = await ok(w.hotelA, 'post', '/marketplace/vendors', { name: `Contact hotel ${uniq()}`, type: 'HOTEL', email: deskEmail, phone: deskPhone });
  });
  afterEach(async () => {
    delete process.env.OFFER_CONTACT_SHARING;
    await ctx.prisma.userBlock.deleteMany({ where: { blockerUserId: { in: [w.travelerA.id, w.hotelA.id] } } });
    await ctx.prisma.user.updateMany({ where: { id: { in: [w.travelerA.id, w.hotelA.id] } }, data: { status: 'ACTIVE', deletedAt: null } });
    await ctx.prisma.tenant.update({ where: { id: w.hotelA.tenantId }, data: { status: 'ACTIVE' } });
  });
  afterAll(async () => {
    await ctx?.prisma.user.update({ where: { id: w.travelerA.id }, data: { phone: null } });
    await ctx?.close();
  });

  it('shows each side the other one; the provider side is the business contact, never the person’s own email', async () => {
    const { id } = await accepted();
    const traveler = await ctx.prisma.user.findUniqueOrThrow({ where: { id: w.travelerA.id } });
    const seenByTraveler = await view(w.travelerA, id);
    expect(seenByTraveler.contact).toEqual({ name: vendor.name, phone: deskPhone, email: deskEmail });
    expect(JSON.stringify(seenByTraveler)).not.toContain(w.hotelA.email);
    expect((await view(w.hotelA, id)).contact).toEqual({ name: `${traveler.firstName} ${traveler.lastName}`, phone: travelerPhone, email: w.travelerA.email });
  });

  it('shows nothing before acceptance, and says that accepting shares details', async () => {
    const { id } = await offered();
    await expectHidden(id);
    expect((await view(w.travelerA, id)).contactSharing).toBe(true);
  });

  it('shares nothing when the offer was accepted without the notice, as older apps do', async () => {
    await expectHidden((await accepted('HOTEL', {})).id);
    await expectHidden((await accepted('HOTEL', { shareContact: false })).id);
  });

  it('never puts details in a list or in the answer to accepting', async () => {
    const r = await offered();
    const answer = await ok(w.travelerA, 'post', `/marketplace/requests/${r.id}/offers/${r.offerId}/accept`, { shareContact: true });
    expect(holdsDetails(answer)).toEqual([]);
    const lists = await Promise.all([ok(w.travelerA, 'get', '/marketplace/requests/mine'), ok(w.hotelA, 'get', '/marketplace/requests/offers/mine'), ok(w.hotelB, 'get', '/marketplace/requests/open')]);
    expect(lists[0].items.map((i: any) => i.id)).toContain(r.id);
    expect(holdsDetails(lists)).toEqual([]);
  });

  it('refuses everybody else: a provider whose offer was not chosen, a colleague, another organization, another traveler', async () => {
    const r = await offered();
    await ok(w.hotelB, 'post', `/marketplace/requests/${r.id}/offers`, { priceCents: 30_000 });
    await ok(w.travelerA, 'post', `/marketplace/requests/${r.id}/offers/${r.offerId}/accept`, { shareContact: true });
    const loser = await view(w.hotelB, r.id);
    expect(loser.contact).toBeUndefined();
    expect(holdsDetails(loser)).toEqual([]);
    for (const other of [w.transportA, w.opA, w.travelerB]) expect((await call(other, 'get', `/marketplace/requests/${r.id}`)).status).toBe(404);

    // Staff of an organization that posted a request see the request, but not the provider's details.
    const req = await ok(w.opA, 'post', '/marketplace/requests', { serviceType: 'HOTEL', title: `Contact ${uniq()}`, travelers: 2 });
    const offer = await ok(w.hotelA, 'post', `/marketplace/requests/${req.id}/offers`, { priceCents: 20_000, vendorId: vendor.id });
    await ok(w.opA, 'post', `/marketplace/requests/${req.id}/offers/${offer.id}/accept`, { shareContact: true });
    expect((await view(w.opA, req.id)).contact.email).toBe(deskEmail);
    const colleague = await call(w.staffA, 'get', `/marketplace/requests/${req.id}`);
    expect(colleague.body.data?.contact).toBeUndefined();
    expect(holdsDetails(colleague.body)).toEqual([]);
  });

  it('stops when either one blocks the other', async () => {
    const { id } = await accepted();
    for (const [blockerUserId, blockedUserId] of [[w.travelerA.id, w.hotelA.id], [w.hotelA.id, w.travelerA.id]]) {
      await ctx.prisma.userBlock.create({ data: { blockerUserId, blockedUserId } });
      await expectHidden(id);
      await ctx.prisma.userBlock.deleteMany({ where: { blockerUserId, blockedUserId } });
    }
    expect((await view(w.travelerA, id)).contact.email).toBe(deskEmail);
  });

  it('stops when the other account is deleted or locked, or the business is suspended', async () => {
    const { id } = await accepted();
    for (const [gone, viewer] of [[w.travelerA, w.hotelA], [w.hotelA, w.travelerA]]) {
      for (const data of [{ deletedAt: new Date() }, { status: 'LOCKED' as const }, { status: 'INACTIVE' as const }]) {
        await ctx.prisma.user.update({ where: { id: gone.id }, data });
        const seen = await view(viewer, id);
        expect([seen.contact, holdsDetails(seen)]).toEqual([undefined, []]);
        await ctx.prisma.user.update({ where: { id: gone.id }, data: { deletedAt: null, status: 'ACTIVE' } });
      }
    }
    await ctx.prisma.tenant.update({ where: { id: w.hotelA.tenantId }, data: { status: 'SUSPENDED' } });
    expect((await view(w.travelerA, id)).contact).toBeUndefined();
  });

  it('stops when the request or the booking made from the offer is cancelled', async () => {
    const a = await accepted();
    const booking = await ok(w.travelerA, 'post', `/marketplace/requests/${a.id}/offers/${a.offerId}/convert-to-booking`, {});
    expect((await view(w.travelerA, a.id)).contact.phone).toBe(deskPhone);
    await ctx.prisma.listingBooking.update({ where: { id: booking.id }, data: { status: 'CANCELLED' } });
    await expectHidden(a.id);

    const b = await accepted();
    await ctx.prisma.marketplaceRequest.update({ where: { id: b.id }, data: { status: 'CLOSED' } });
    await expectHidden(b.id);

    const t = await accepted('TRANSPORT');
    const van = await ok(w.transportA, 'post', '/transport/vehicles', { type: 'VAN', plateNumber: `CON-${uniq()}`, capacity: 6 });
    const trip = await ok(w.transportA, 'post', `/marketplace/requests/${t.id}/offers/${t.offerId}/convert-to-booking`, { vehicleId: van.id, scheduledAt: new Date(Date.now() + 40 * 86_400_000).toISOString() });
    expect((await view(w.transportA, t.id)).contact.phone).toBe(travelerPhone);
    await ctx.prisma.transportAssignment.update({ where: { id: trip.id }, data: { status: 'CANCELLED' } });
    expect((await view(w.transportA, t.id)).contact).toBeUndefined();
  });

  it('a request cannot carry the server’s own record of a booking', async () => {
    const req = await ok(w.travelerA, 'post', '/marketplace/requests', {
      serviceType: 'HOTEL', title: `Contact ${uniq()}`, requirements: { stars: 4, _conversion: { kind: 'LISTING_BOOKING', resultId: '00000000-0000-4000-8000-000000000000' } },
    });
    expect((await view(w.travelerA, req.id)).requirements).toEqual({ stars: 4 });
  });

  it('the switch hides everything at once, also what was shared before, and turns the notice off', async () => {
    const { id } = await accepted();
    process.env.OFFER_CONTACT_SHARING = 'false';
    await expectHidden(id);
    expect((await view(w.travelerA, id)).contactSharing).toBe(false);
    const during = await accepted();
    delete process.env.OFFER_CONTACT_SHARING;
    expect((await view(w.travelerA, id)).contact.email).toBe(deskEmail);
    // Accepted while it was off: the traveler was never told, so it stays hidden.
    await expectHidden(during.id);
  });
});
