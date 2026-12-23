import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { api, createTestApp, TestContext } from './app';
import { bearer, buildWorld, World } from './fixtures';

/**
 * F4 — the public inquiry route recognises a signed-in caller. Before: public
 * routes never resolved the principal, so every inquiry was stored as anonymous.
 * Now a valid token attributes the inquiry; a missing or invalid one leaves it
 * anonymous (the route stays public and grants nothing new).
 */

const uniq = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;

describe('F4: inquiries from signed-in users are attributed', () => {
  let ctx: TestContext;
  let w: World;
  let listing: any;

  const inquire = (headers: Record<string, string> = {}, body: Record<string, unknown> = {}) =>
    ctx.http().post(api(`/marketplace/listings/${listing.id}/inquiries`)).set(headers).send({ message: `Is it free? ${uniq()}`, email: 'guest@example.test', ...body });
  const stored = (id: string) => ctx.prisma.listingInquiry.findUniqueOrThrow({ where: { id } });

  beforeAll(async () => {
    ctx = await createTestApp();
    w = await buildWorld(ctx);
    const res = await ctx.http().post(api('/marketplace/listings')).set(bearer(w.transportB))
      .send({ title: `Inquiry coach ${uniq()}`, category: 'transport_service', priceFrom: 90 });
    listing = res.body.data;
  });
  afterAll(async () => ctx?.close());

  it('a signed-in traveler is recorded as the author', async () => {
    const res = await inquire(bearer(w.travelerA));
    expect(res.status).toBe(201);
    expect((await stored(res.body.data.id)).fromUserId).toBe(w.travelerA.id);
    // The seller sees who asked.
    const list = await ctx.http().get(api(`/marketplace/listings/${listing.id}/inquiries`)).set(bearer(w.transportB));
    expect(list.body.data.find((i: any) => i.id === res.body.data.id)?.fromUserId).toBe(w.travelerA.id);
  });

  it('anonymous, malformed and forged tokens stay anonymous and are not refused', async () => {
    const forged = `${w.travelerA.token.slice(0, -4)}AAAA`;
    for (const headers of [{}, { Authorization: 'Bearer not-a-jwt' }, { Authorization: `Bearer ${forged}` }, { Authorization: 'Basic abc' }]) {
      const res = await inquire(headers);
      expect(res.status, JSON.stringify(headers)).toBe(201);
      expect((await stored(res.body.data.id)).fromUserId, JSON.stringify(headers)).toBeNull();
    }
  });

  it('nobody can name the author in the body', async () => {
    const res = await inquire({}, { fromUserId: w.travelerB.id });
    expect(res.status).toBe(400);
  });

  it('the same question sent again after a lost answer reaches the seller once', async () => {
    const question = { message: `Still free? ${uniq()}`, partySize: 2, startDate: '2027-03-01' };
    const first = await inquire(bearer(w.travelerA), question);
    const again = await inquire(bearer(w.travelerA), question);
    expect([first.status, again.status]).toEqual([201, 201]);
    expect(again.body.data.id).toBe(first.body.data.id);
    const notices = await ctx.prisma.notification.count({ where: { type: 'REQUEST_OFFER', body: question.message } });
    // Another detail, or another person, is another question.
    const other = await inquire(bearer(w.travelerA), { ...question, partySize: 3 });
    const someoneElse = await inquire(bearer(w.travelerB), question);
    expect(new Set([first, other, someoneElse].map((r) => r.body.data.id)).size).toBe(3);
    expect(await ctx.prisma.listingInquiry.count({ where: { message: question.message } })).toBe(3);
    // One round of notices for the first two sends, one each for the other two.
    expect(await ctx.prisma.notification.count({ where: { type: 'REQUEST_OFFER', body: question.message } })).toBe(notices * 3);
    // Once it is answered, asking the same again is a new question.
    await ctx.http().put(api(`/marketplace/inquiries/${first.body.data.id}`)).set(bearer(w.transportB)).send({ response: 'Yes.' });
    expect((await inquire(bearer(w.travelerA), question)).body.data.id).not.toBe(first.body.data.id);
  });
});

describe('a seller’s reply reaches the person who asked', () => {
  let ctx: TestContext;
  let w: World;
  let listing: any;
  let inquiryId: string;

  const sent = (who: { token: string }) => ctx.http().get(api('/marketplace/inquiries/mine')).set(bearer(who as any));

  beforeAll(async () => {
    ctx = await createTestApp();
    w = await buildWorld(ctx);
    const created = await ctx.http().post(api('/marketplace/listings')).set(bearer(w.transportB))
      .send({ title: `Reply coach ${uniq()}`, category: 'transport_service', priceFrom: 90 });
    listing = created.body.data;
    const asked = await ctx.http().post(api(`/marketplace/listings/${listing.id}/inquiries`)).set(bearer(w.travelerA)).send({ message: 'Is it free on Friday?' });
    inquiryId = asked.body.data.id;
  });
  afterAll(async () => ctx?.close());

  it('the sender reads the reply and is notified; nobody else sees it', async () => {
    const before = await sent(w.travelerA);
    expect(before.status).toBe(200);
    expect(before.body.data.find((i: any) => i.id === inquiryId)).toMatchObject({ listingId: listing.id, response: null, status: 'NEW' });

    const reply = await ctx.http().put(api(`/marketplace/inquiries/${inquiryId}`)).set(bearer(w.transportB)).send({ response: 'Yes, from 9am.' });
    expect(reply.status).toBe(200);

    const after = await sent(w.travelerA);
    expect(after.body.data.find((i: any) => i.id === inquiryId)).toMatchObject({ response: 'Yes, from 9am.', status: 'RESPONDED' });
    const notified = await ctx.prisma.notification.findFirst({ where: { recipientId: w.travelerA.id, link: `/marketplace/${listing.id}` } });
    expect(notified?.body).toBe('Yes, from 9am.');

    expect((await sent(w.travelerB)).body.data.some((i: any) => i.id === inquiryId)).toBe(false);
    expect((await ctx.http().get(api('/marketplace/inquiries/mine'))).status).toBe(401);
  });

  it('another organization cannot reply', async () => {
    const res = await ctx.http().put(api(`/marketplace/inquiries/${inquiryId}`)).set(bearer(w.opA)).send({ response: 'No.' });
    expect(res.status).toBe(404);
  });
});
