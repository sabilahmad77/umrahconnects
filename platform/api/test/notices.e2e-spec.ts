import { createHmac, randomUUID } from 'crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { api, createTestApp, TestContext, tokenFromMail } from './app';
import { Actor, bearer, buildWorld, World } from './fixtures';
import { NotificationsService } from '../src/modules/notifications/notifications.service';

/**
 * Money, trips, groups, visas, quotes, reports and access: everyone concerned hears of it once,
 * in the app and, for what cannot wait, by email. Emails carry no name, amount or reason.
 */
type Method = 'get' | 'post' | 'put' | 'patch' | 'delete';
const uniq = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
const inDays = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);

describe('notices of what happened, in the app and by email', () => {
  let ctx: TestContext;
  let w: World;
  let start: Date;
  let mailsBefore: number;

  const ok = async (a: Actor, method: Method, path: string, body?: Record<string, unknown>) => {
    const req = ctx.http()[method](api(path)).set(bearer(a)).set('Idempotency-Key', uniq() + uniq());
    const res = await (body !== undefined ? req.send(body) : req);
    if (res.status >= 300) throw new Error(`${a.email} ${method.toUpperCase()} ${path} → ${res.status} ${JSON.stringify(res.body)}`);
    return res.body?.data ?? res.body;
  };
  const notices = (a: Actor) =>
    ctx.prisma.notification.findMany({ where: { recipientId: a.id, createdAt: { gte: start } }, orderBy: { createdAt: 'asc' } });
  const inbox = async (a: Actor) => (await notices(a)).map((n) => (n.link ? `${n.title} → ${n.link}` : n.title));
  const mailsTo = (a: { email: string }) => ctx.mails.slice(mailsBefore).filter((m) => m.to === a.email);
  const subjects = (a: { email: string }) => mailsTo(a).map((m) => m.subject);
  /** From here on, only what happens next is looked at. */
  const from = async () => {
    await new Promise((resolve) => setTimeout(resolve, 5));
    start = new Date();
    mailsBefore = ctx.mails.length;
  };
  const providerEvent = async (type: string, data: Record<string, unknown>) => {
    const raw = JSON.stringify({ id: `evt_${uniq()}`, type, data });
    const signature = `sha256=${createHmac('sha256', 'test-sandbox-webhook-secret').update(raw).digest('hex')}`;
    const res = await ctx.http().post(api('/payments/webhook/sandbox')).set('Content-Type', 'application/json').set('x-signature', signature).send(raw);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return res.body.data.result as string;
  };
  const listingOf = (seller: Actor) =>
    ok(seller, 'post', '/marketplace/listings', { title: `Room ${uniq()}`, category: 'hotel_room', priceFrom: 250, pricingModel: 'PER_PERSON' });

  /** A traveler record of opA linked to the account of `traveler`. */
  const linked = async (traveler: Actor) => {
    const pilgrim = await ok(w.opA, 'post', '/pilgrims', { firstName: 'Amina', lastName: 'Rahman', email: traveler.email, passportNumber: `N-${uniq()}`, nationality: 'PK' });
    await ok(w.opA, 'post', `/pilgrims/${pilgrim.id}/account-links`, {});
    await ok(traveler, 'post', '/travelers/me/links/accept', { token: tokenFromMail(mailsTo(traveler).at(-1)!.text) });
    return pilgrim;
  };
  const tripBooking = async (pilgrimIds: string[]) => {
    const pkg = await ok(w.opA, 'post', '/packages', { name: `P ${uniq()}`, type: 'UMRAH', priceAdult: 1000 });
    return ok(w.opA, 'post', '/bookings', { packageId: pkg.id, pilgrimIds });
  };

  beforeAll(async () => {
    ctx = await createTestApp();
    w = await buildWorld(ctx);
  });
  beforeEach(from);
  afterAll(async () => ctx?.close());

  it('a refund, a failed refund and money that came too late reach the customer and the people who handle money', async () => {
    const listing = await listingOf(w.opA);
    const booking = await ok(w.travelerA, 'post', `/marketplace/listings/${listing.id}/bookings`, { partySize: 2, customerName: 'Amina Rahman' });
    expect((await notices(w.opA))[0].body).toBe('2 people, SAR 500.00. Confirm or decline it.');
    const { paymentId } = await ok(w.travelerA, 'post', '/payments/checkout', { listingBookingId: booking.id });
    const { gatewayRef } = await ctx.prisma.payment.findUniqueOrThrow({ where: { id: paymentId } });
    expect(await providerEvent('payment.captured', { providerRef: gatewayRef })).toBe('captured');

    await from();
    await ok(w.financeA, 'post', `/payments/${paymentId}/refund`, { amount: 200, reason: 'internal: staff note' });
    expect(await inbox(w.travelerA)).toEqual(['A refund was made to you → /my-bookings']);
    expect(await inbox(w.opA)).toEqual([`Refund made → /marketplace/${listing.id}`]);
    expect(await inbox(w.financeA)).toEqual([]);
    expect(subjects(w.travelerA)).toEqual([`Refund receipt: SAR 200.00, ${booking.id.slice(0, 8).toUpperCase()}`]);

    await from();
    const { providerRef } = await ctx.prisma.paymentTransaction.findFirstOrThrow({ where: { paymentId, type: 'REFUNDED' } });
    expect(await providerEvent('payment.refund_failed', { providerRef: gatewayRef, refundRef: providerRef, amountCents: 20_000 })).toBe('refund reversed');
    expect(await inbox(w.travelerA)).toEqual(['A refund did not go through → /my-bookings']);
    expect(await inbox(w.financeA)).toEqual(['A refund did not go through → /finance-payments']);
    expect(subjects(w.travelerA)[0]).toContain('A refund did not go through');
    expect(subjects(w.financeA)).toEqual(['A refund did not go through']);

    const late = await ok(w.travelerA, 'post', `/marketplace/listings/${listing.id}/bookings`, { partySize: 1 });
    const attempt = await ok(w.travelerA, 'post', '/payments/checkout', { listingBookingId: late.id });
    const { gatewayRef: lateRef } = await ctx.prisma.payment.findUniqueOrThrow({ where: { id: attempt.paymentId } });
    await ok(w.travelerA, 'post', `/marketplace/bookings/${late.id}/cancel`);
    await from();
    expect(await providerEvent('payment.captured', { providerRef: lateRef })).toContain('held');
    expect(await inbox(w.travelerA)).toEqual(['Your payment arrived after the booking was cancelled → /my-bookings']);
    expect(subjects(w.financeA)).toEqual(['A payment must be refunded']);
    expect(mailsTo(w.financeA)[0].text).not.toMatch(/SAR|250|closed/);
  });

  it('a seller and a customer get emails that say what happened and nothing private', async () => {
    const listing = await listingOf(w.hotelA);
    const inquiry = await ok(w.travelerA, 'post', `/marketplace/listings/${listing.id}/inquiries`, { message: 'My wife uses a wheelchair' });
    await ok(w.travelerA, 'post', `/marketplace/listings/${listing.id}/inquiries`, { message: 'And a second question' });
    // The second arrives while the first is unread: one email an hour is enough.
    expect(subjects(w.hotelA)).toEqual(['New inquiry on your listing']);
    expect(await inbox(w.hotelA)).toHaveLength(2);
    await ok(w.hotelA, 'put', `/marketplace/inquiries/${inquiry.id}`, { response: 'Room 12 is accessible' });
    const booking = await ok(w.travelerA, 'post', `/marketplace/listings/${listing.id}/bookings`, { partySize: 2, customerName: 'Amina Rahman', startDate: inDays(30) });
    await ok(w.hotelA, 'put', `/marketplace/bookings/${booking.id}`, { status: 'CONFIRMED' });
    await ok(w.hotelA, 'put', `/marketplace/bookings/${booking.id}`, { startDate: inDays(31) });
    await ok(w.hotelA, 'put', `/marketplace/bookings/${booking.id}`, { status: 'CANCELLED' });

    expect(subjects(w.hotelA)).toEqual(['New inquiry on your listing', 'New booking to confirm']);
    expect(subjects(w.travelerA)).toEqual(['The seller answered your inquiry', 'Your booking is confirmed', 'Your booking changed', 'Your booking is cancelled']);
    const confirmed = mailsTo(w.travelerA)[1].text;
    expect(confirmed).toContain(booking.id.slice(0, 8).toUpperCase());
    expect(confirmed).toContain('/my-bookings');
    const everything = [...mailsTo(w.hotelA), ...mailsTo(w.travelerA)].map((m) => m.subject + m.text).join('\n');
    expect(everything).not.toMatch(/wheelchair|Room 12|Amina|SAR/);
    expect(everything).not.toContain(listing.name ?? listing.title);
  });

  it('steady work is announced again after an hour, also when a notice in between was not emailed', async () => {
    const listing = await listingOf(w.hotelA);
    await ctx.prisma.notification.updateMany({ where: { recipientId: w.hotelA.id }, data: { readAt: new Date() } });
    // A different question each time: the same one again counts as a retry.
    let asked = 0;
    const ask = () => ok(w.travelerA, 'post', `/marketplace/listings/${listing.id}/inquiries`, { message: `Is it free in week ${++asked}?` });
    const unread = () => ctx.prisma.notification.findMany({ where: { recipientId: w.hotelA.id, readAt: null }, orderBy: { createdAt: 'asc' } });
    await ask();
    await ask();
    expect(subjects(w.hotelA)).toEqual(['New inquiry on your listing']);
    const [first, second] = await unread();
    const ago = (minutes: number) => ({ createdAt: new Date(Date.now() - minutes * 60_000) });
    await ctx.prisma.notification.update({ where: { id: first.id }, data: ago(65) });
    await ctx.prisma.notification.update({ where: { id: second.id }, data: ago(30) });
    await ask();
    expect(subjects(w.hotelA)).toEqual(['New inquiry on your listing', 'New inquiry on your listing']);
  });

  it('an email is not sent to an unconfirmed address, for a switched-off category, or once the notice was read; it follows the language', async () => {
    const service = ctx.app.get(NotificationsService);
    const tell = () => service.notifyUser(w.travelerB.id, { type: 'BOOKING_STATUS', title: 'Test', link: '/my-bookings', email: 'booking-confirmed' });
    await ctx.prisma.user.update({ where: { id: w.travelerB.id }, data: { emailVerifiedAt: null } });
    await tell();
    await ctx.prisma.user.update({ where: { id: w.travelerB.id }, data: { emailVerifiedAt: new Date(), locale: 'ar' } });
    expect(mailsTo(w.travelerB)).toEqual([]);
    expect(await notices(w.travelerB)).toHaveLength(1);

    await tell();
    expect(subjects(w.travelerB)).toEqual(['تم تأكيد حجزك']);
    await ctx.prisma.user.update({ where: { id: w.travelerB.id }, data: { locale: 'en' } });

    const [notice] = await notices(w.travelerB);
    await ok(w.travelerB, 'patch', '/notifications/read', { ids: [notice.id] });
    expect(await (service as any).composeEmail(w.travelerB.id, notice.id)).toBeNull();
    // Another person's notice never becomes this person's email.
    expect(await (service as any).composeEmail(w.travelerA.id, (await notices(w.travelerB))[1].id)).toBeNull();

    await from();
    await ok(w.travelerB, 'put', '/users/me/preferences', { notifications: { inApp: { bookings: false } } });
    await tell();
    expect([await inbox(w.travelerB), subjects(w.travelerB)]).toEqual([[], []]);
    await ctx.prisma.userPreference.deleteMany({ where: { userId: w.travelerB.id } });
  });

  it('a trip that changes, a visa that is sent back and a rejected document reach the traveler', async () => {
    const pilgrim = await linked(w.travelerB);
    const booking = await tripBooking([pilgrim.id]);
    await ok(w.opA, 'put', `/bookings/${booking.id}`, { departureDate: inDays(40), returnDate: inDays(50) });
    // A draft is the organizer's own work.
    expect((await inbox(w.travelerB)).filter((t) => t.includes('booking'))).toEqual([]);
    await ok(w.opA, 'put', `/bookings/${booking.id}/status`, { status: 'CONFIRMED' });

    await from();
    await ok(w.staffA, 'put', `/bookings/${booking.id}`, { departureDate: inDays(41), returnDate: inDays(50) });
    await ok(w.staffA, 'put', `/bookings/${booking.id}`, { departureDate: inDays(41), returnDate: inDays(50) });
    expect(await inbox(w.travelerB)).toEqual(['Your trip booking changed → /travel-plan']);
    expect(await inbox(w.opA)).toEqual([`Booking dates changed → /bookings/${booking.id}`]);
    expect(subjects(w.travelerB)).toEqual(['Your booking changed']);

    await from();
    const visa = await ok(w.opA, 'post', '/compliance/visas', { pilgrimId: pilgrim.id, regulatorySystem: 'NUSUK_MASAR', visaType: 'UMRAH' });
    await ok(w.opA, 'put', `/compliance/visas/${visa.id}/submit`);
    await ok(w.opA, 'put', `/compliance/visas/${visa.id}`, { status: 'DOCUMENTS_COLLECTING' });
    await ok(w.opA, 'put', `/compliance/visas/${visa.id}/submit`);
    await ok(w.staffA, 'put', `/compliance/visas/${visa.id}`, { status: 'UNDER_REVIEW' });
    await ok(w.opA, 'put', `/compliance/visas/${visa.id}/approve`, { visaNumber: 'V-SECRET-1' });
    expect((await inbox(w.travelerB)).map((t) => t.split(' → ')[0])).toEqual([
      'Your visa application was submitted', 'Your visa application needs more documents', 'Your visa application was submitted',
      'Your visa application is under review', 'Your visa was approved',
    ]);
    expect(subjects(w.travelerB)).toHaveLength(2);
    expect(await inbox(w.opA)).toEqual([`Visa application under review → /compliance/${visa.id}`]);
    const all = [...(await notices(w.travelerB)), ...(await notices(w.opA)), ...mailsTo(w.travelerB)];
    expect(JSON.stringify(all)).not.toMatch(/V-SECRET-1|Amina/);

    await from();
    await ok(w.staffA, 'delete', `/bookings/${booking.id}/pilgrims/${pilgrim.id}`);
    expect(await inbox(w.travelerB)).toEqual(['You were removed from a trip booking → /travel-plan']);

    await from();
    const [link] = (await ok(w.travelerB, 'get', '/travelers/me/links')) as any[];
    await ok(w.travelerB, 'delete', `/travelers/me/links/${link.id ?? link.linkId}`);
    expect(await inbox(w.opA)).toEqual([`A traveler ended the link to their account → /pilgrims/${pilgrim.id}`]);
  });

  it('a traveler hears once of an invoice issued to them, and of no other', async () => {
    const newcomer = await ok(w.opA, 'post', '/pilgrims', { firstName: 'Not', lastName: 'Linked', passportNumber: `N-${uniq()}`, nationality: 'PK' });
    const [pA, pB] = [await linked(w.travelerA), await linked(w.travelerB)];
    const alone = await tripBooking([pA.id]);
    const family = await tripBooking([pA.id, pB.id, newcomer.id]);
    const draft = (body: Record<string, unknown>) => ok(w.opA, 'post', '/finance/invoices', { issuedToName: 'Payer', subtotal: 731, notes: 'STAFF-ONLY', ...body });
    const put = (id: string, body: Record<string, unknown>, step = '') => ok(w.opA, 'put', `/finance/invoices/${id}${step}`, body);
    const told = async () => ({ A: await inbox(w.travelerA), B: await inbox(w.travelerB), mails: [subjects(w.travelerA), subjects(w.travelerB)] });
    const line = (id: string) => `You have a new invoice → /travel-plan/invoices/${id}`;
    const MAIL = 'You have a new invoice';

    // The only traveler of a booking: nothing for the draft, one notice when it is issued.
    await from();
    const first = await draft({ bookingId: alone.id });
    expect(await told()).toEqual({ A: [], B: [], mails: [[], []] });
    await put(first.id, {}, '/issue');
    expect(await told()).toEqual({ A: [line(first.id)], B: [], mails: [[MAIL], []] });
    expect((await notices(w.travelerA))[0].body).toContain(first.invoiceRef);
    expect(mailsTo(w.travelerA)[0].text).not.toMatch(new RegExp(`731|SAR|STAFF|Payer|Rahman|${first.invoiceRef}`));
    expect(mailsTo(w.travelerA)[0].text).toContain(`/travel-plan/invoices/${first.id}`);
    // Issued again, changed, naming the same traveler by hand, or paid: they already know.
    await put(first.id, { status: 'DRAFT' }, '/status');
    await put(first.id, { status: 'SENT' }, '/status');
    await put(first.id, { notes: 'x' });
    await put(first.id, { pilgrimId: pA.id });
    await ok(w.opA, 'post', `/finance/invoices/${first.id}/payments`, { amount: 100, method: 'cash' });
    expect(await told()).toEqual({ A: [line(first.id)], B: [], mails: [[MAIL], []] });

    // Several travelers: nobody until one is chosen on the issued invoice, then only that one.
    await from();
    const shared = await draft({ bookingId: family.id });
    await put(shared.id, {}, '/issue');
    await put(shared.id, { pilgrimId: newcomer.id });
    expect(await told()).toEqual({ A: [], B: [], mails: [[], []] });
    await put(shared.id, { pilgrimId: pB.id });
    expect(await told()).toEqual({ A: [], B: [line(shared.id)], mails: [[], [MAIL]] });
    await put(shared.id, { pilgrimId: pA.id });
    await put(shared.id, { pilgrimId: pB.id });
    expect(await told()).toEqual({ A: [line(shared.id)], B: [line(shared.id)], mails: [[MAIL], [MAIL]] });

    // Chosen on a draft, issued through the edit form; a supplier's invoice, a void one; a removed record.
    await from();
    const chosen = await draft({ pilgrimId: pB.id });
    await put(chosen.id, { status: 'ISSUED' });
    const supplier = await draft({ type: 'VENDOR', pilgrimId: pB.id });
    await put(supplier.id, {}, '/issue');
    const dropped = await draft({ pilgrimId: pB.id });
    await put(dropped.id, {}, '/void');
    expect(await told()).toEqual({ A: [], B: [line(chosen.id)], mails: [[], [MAIL]] });

    await from();
    const late = await draft({ pilgrimId: pB.id });
    await ctx.prisma.pilgrim.update({ where: { id: pB.id }, data: { deletedAt: new Date() } });
    await put(late.id, {}, '/issue');
    expect(await told()).toEqual({ A: [], B: [], mails: [[], []] });
  });

  it('an invoice notice reported twice at the same moment is stored and emailed once', async () => {
    const service = ctx.app.get(NotificationsService);
    const news = { type: 'BOOKING_STATUS', title: 'Twice', link: '/travel-plan', email: 'invoice-issued' as const, once: `invoice:${randomUUID()}` };
    await Promise.all(Array.from({ length: 6 }, () => service.notifyUser(w.travelerA.id, news)));
    await service.notifyUser(w.travelerB.id, news);
    expect([(await notices(w.travelerA)).length, subjects(w.travelerA).length]).toEqual([1, 1]);
    expect([(await notices(w.travelerB)).length, subjects(w.travelerB).length]).toEqual([1, 1]);
  });

  it('group members and travelers of its bookings hear of new dates and a cancellation once each', async () => {
    const pilgrim = await linked(w.travelerB);
    const booking = await tripBooking([pilgrim.id]);
    await ok(w.opA, 'put', `/bookings/${booking.id}/status`, { status: 'CONFIRMED' });
    const group = await ok(w.opA, 'post', '/groups', { name: `Group ${uniq()}`, departureDate: inDays(60), returnDate: inDays(70) });
    await ok(w.opA, 'put', `/bookings/${booking.id}/assign-group`, { groupId: group.id });

    await from();
    const invite = await ok(w.opA, 'post', `/groups/${group.id}/invites`, { inviteeEmail: w.travelerA.email, message: 'Join us, Amina' });
    expect(subjects(w.travelerA)).toEqual(['You are invited to a trip group']);
    expect(mailsTo(w.travelerA)[0].text).not.toContain('Amina');
    await ok(w.opA, 'post', `/groups/invites/${invite.id}/revoke`);
    expect(await inbox(w.travelerA)).toEqual([]);
    const second = await ok(w.opA, 'post', `/groups/${group.id}/invites`, { inviteeEmail: w.travelerA.email });
    await ok(w.travelerA, 'post', `/groups/invites/${second.id}/respond`, { accept: true });
    expect(await inbox(w.opA)).toEqual([`traveler-a Fixture joined "${group.name}" → /groups/${group.id}`]);

    await from();
    await ok(w.opA, 'put', `/groups/${group.id}`, { departureDate: inDays(61) });
    await ok(w.opA, 'put', `/groups/${group.id}`, { notes: 'No news for anyone' });
    expect(await inbox(w.travelerA)).toEqual([`The dates of "${group.name}" changed → /social/groups/${group.id}`]);
    expect(await inbox(w.travelerB)).toEqual([`The dates of "${group.name}" changed → /travel-plan`]);

    await from();
    await ok(w.opA, 'put', `/groups/${group.id}`, { status: 'CANCELLED' });
    expect(await inbox(w.travelerA)).toEqual([`"${group.name}" was cancelled → /social/groups/${group.id}`]);
    expect(subjects(w.travelerB)).toEqual(['Your trip group was cancelled']);
    expect(await inbox(w.opA)).toEqual([]);
  });

  it('quotes: the seller hears of the request and the answer, the buyer hears of the price', async () => {
    const listing = await listingOf(w.hotelA);
    const quote = await ok(w.opA, 'post', '/marketplace/quotes', { listingId: listing.id, requirements: 'forty rooms' });
    expect(await inbox(w.hotelA)).toEqual([`New quote request for "${listing.name ?? listing.title}" → /marketplace?tab=quotes`]);
    await from();
    await ok(w.hotelA, 'put', `/marketplace/quotes/${quote.id}`, { quotedPrice: 900 });
    expect(subjects(w.opA)).toEqual(['You received a quote']);
    expect((await notices(w.opA))[0].link).toBe('/marketplace?tab=quotes&side=requested');
    await from();
    await ok(w.opA, 'put', `/marketplace/quotes/${quote.id}/accept`);
    expect(await inbox(w.hotelA)).toEqual(['Your quote was accepted → /marketplace?tab=quotes']);
  });

  it('closing a request tells the providers whose offers were waiting', async () => {
    const request = await ok(w.travelerA, 'post', '/marketplace/requests', { serviceType: 'HOTEL', title: `Two rooms ${uniq()}` });
    await ok(w.hotelA, 'post', `/marketplace/requests/${request.id}/offers`, { priceCents: 125_050, title: 'Deluxe' });
    expect(subjects(w.travelerA)).toEqual(['New offer on your request']);
    await ok(w.travelerA, 'post', `/marketplace/requests/${request.id}/close`);
    expect(await inbox(w.hotelA)).toEqual([`A request you made an offer on was closed → /requests/${request.id}`]);
  });

  it('a conversation has one unread notice; a removed message leaves no copy in it', async () => {
    const conv = await ok(w.travelerA, 'post', '/social/conversations/open', { recipientUserId: w.hotelB.id });
    await ok(w.travelerA, 'post', `/social/conversations/${conv.id}/messages`, { body: 'First' });
    const last = await ok(w.travelerA, 'post', `/social/conversations/${conv.id}/messages`, { body: 'Second' });
    expect((await notices(w.hotelB)).map((n) => [n.body, n.link])).toEqual([['Second', `/messages?c=${conv.id}`]]);

    const report = await ok(w.hotelB, 'post', '/social/reports', { targetType: 'message', targetId: last.id, reason: 'abuse' });
    await from();
    await ok(w.superAdmin, 'patch', `/social/reports/${report.id}`, { status: 'actioned', hideTarget: true });
    expect(await ctx.prisma.notification.count({ where: { recipientId: w.hotelB.id, type: 'MESSAGE', body: 'Second' } })).toBe(0);
    expect(await inbox(w.hotelB)).toEqual(['We reviewed your report']);
    expect(await inbox(w.travelerA)).toEqual(['Your message was removed → /contact']);
    // Neither side learns who the other person or the moderator is.
    const told = JSON.stringify([...(await notices(w.hotelB)), ...(await notices(w.travelerA))]);
    expect(told).not.toContain(w.superAdmin.id);
    expect((await notices(w.travelerA)).map((n) => n.actorId)).toEqual([null]);
    expect(JSON.stringify(await notices(w.travelerA))).not.toMatch(new RegExp(`${w.hotelB.id}|hotel-b|Second`));

    await from();
    await ok(w.superAdmin, 'post', `/social/reports/${report.id}/restore`, { reason: 'reviewed again' });
    expect(await inbox(w.travelerA)).toEqual(['Your message is visible again']);
  });

  it('a withdrawn connection request takes its notice with it', async () => {
    await ctx.prisma.connection.deleteMany({ where: { OR: [{ requesterId: w.hotelB.id }, { recipientId: w.hotelB.id }] } });
    await ok(w.travelerB, 'post', '/connections/request', { recipientId: w.hotelB.id });
    expect(await inbox(w.hotelB)).toHaveLength(1);
    await ok(w.travelerB, 'delete', `/connections/with/${w.hotelB.id}`);
    expect(await inbox(w.hotelB)).toEqual([]);
  });

  it('a visa ticket nobody has is announced to those who manage visas; a former assignee is told', async () => {
    const ticket = await ok(w.staffA, 'post', '/visa-requests', { subject: 'Passport question', requesterName: 'X', requesterEmail: `x-${uniq()}@people.test` });
    expect(await inbox(w.opA)).toEqual([`New visa request ${ticket.ticketNumber} → /visa-requests/${ticket.id}`]);
    await ok(w.opA, 'put', `/visa-requests/${ticket.id}/assign`, { assigneeId: w.staffA.id });
    await from();
    await ok(w.opA, 'put', `/visa-requests/${ticket.id}/assign`, { assigneeId: null });
    expect(await inbox(w.staffA)).toEqual([`Visa request ${ticket.ticketNumber} is no longer assigned to you → /visa-requests/${ticket.id}`]);
  });

  it('a new role and a suspended organization are told to the people they concern, without the reason', async () => {
    const role = await ctx.prisma.role.findFirstOrThrow({ where: { tenantId: null, name: 'FINANCE_MANAGER' } });
    await ok(w.opA, 'post', `/organization/members/${w.staffA.id}/roles`, { roleId: role.id });
    await ok(w.opA, 'delete', `/organization/members/${w.staffA.id}/roles/${role.id}`);
    expect(await inbox(w.staffA)).toEqual(['Your access changed → /settings', 'Your access changed → /settings']);

    await ok(w.superAdmin, 'put', `/admin/tenants/${w.tenants.transportB}/status`, { status: 'SUSPENDED', reason: 'Fraud suspicion' });
    await ok(w.superAdmin, 'put', `/admin/tenants/${w.tenants.transportB}/status`, { status: 'ACTIVE' });
    expect(subjects(w.transportB)).toEqual(['Your organization’s access is suspended', 'Your organization is active again']);
    expect(JSON.stringify([await notices(w.transportB), mailsTo(w.transportB)])).not.toContain('Fraud');
  });

  it('one recipient who cannot be reached does not silence the others', async () => {
    const service = ctx.app.get(NotificationsService);
    await (service as any).deliver({ type: 'SYSTEM', title: 'For all' }, undefined, async () => [{ id: randomUUID() }, { id: w.travelerA.id }]);
    expect(await inbox(w.travelerA)).toEqual(['For all']);
  });
});
