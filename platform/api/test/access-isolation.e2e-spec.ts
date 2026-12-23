import { Prisma } from '@prisma/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { api, createTestApp, TestContext, tokenFromMail } from './app';
import { Actor, bearer, buildWorld, World } from './fixtures';
import { AccessPolicyCheck } from '../src/modules/rbac/access-policy.check';
import { RbacService } from '../src/modules/rbac/rbac.service';
import { PUBLIC, ROLES } from './support/access-matrix';

/**
 * Every endpoint that takes a record id, called with real records by somebody they do not
 * belong to. The bodies are valid, so a refusal comes from ownership and not from input checks,
 * and afterwards the owner makes the same calls to prove that the records and bodies were real.
 *
 * An endpoint with an id in its path must be in CASES or, with a reason, in OPEN_BY_DESIGN;
 * the first test fails otherwise.
 */

const uniq = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
const day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
const PDF = Buffer.concat([Buffer.from('%PDF-1.7\n'), Buffer.alloc(128, 0x20)]);
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
type Method = 'get' | 'post' | 'put' | 'patch' | 'delete';

const OPEN_BY_DESIGN: Record<string, string> = {
  'POST /plugins/:pluginId/install': 'a catalogue name; changes the caller\'s own organization',
  'DELETE /plugins/:pluginId': 'a catalogue name; changes the caller\'s own organization',
  'POST /marketplace/listings/:id/bookings': 'anyone may book a published listing',
  'POST /marketplace/requests/:id/offers': 'sellers answer open requests of other organizations',
  'POST /social/accounts/:id/follow': 'following somebody else is the purpose',
  'DELETE /social/blocks/:userId': 'names another person; changes the caller\'s own block list',
  'DELETE /connections/with/:userId': 'names another person; changes the caller\'s own connection',
  'GET /connections/status/:userId': 'names another person; shows the caller\'s own connection',
};

/** Answered with nothing instead of a refusal; the exact answer is checked. */
const ANSWERS_NOTHING: Record<string, unknown> = {
  'POST /groups/:id/leave': { left: true },
  'GET /groups/:id/incidents': [],
  'GET /hotels/:id/allotments': [],
  'GET /hotels/:id/assignments': [],
};

/** `body` is sent as the query of a GET. */
interface Case { owner: Actor; stranger: Actor; ids: string[]; body?: object; file?: 'pdf' }

describe('records of another organization or person', () => {
  let ctx: TestContext;
  let w: World;
  const CASES: Record<string, Case> = {};
  let withIds: string[];

  const send = (a: Actor, method: Method, path: string, body?: object) => {
    const req = ctx.http()[method](api(path)).set(bearer(a));
    if (path.endsWith('/refund')) req.set('Idempotency-Key', `isolation-${uniq()}`);
    return body ? req.send(body) : req;
  };
  const ok = async (a: Actor, method: Method, path: string, body?: object) => {
    const res = await send(a, method, path, body);
    if (res.status >= 300) throw new Error(`${a.email} ${method} ${path} -> ${res.status} ${JSON.stringify(res.body)}`);
    return res.body?.data ?? res.body;
  };
  const run = (key: string, who: 'owner' | 'stranger') => {
    const c = CASES[key];
    const [method, path] = key.split(' ');
    let i = 0;
    const url = path.replace(/:\w+/g, () => c.ids[i++]);
    if (method === 'GET') return send(c[who], 'get', url).query(c.body ?? {});
    const req = send(c[who], method.toLowerCase() as Method, url, c.file ? undefined : c.body);
    return c.file ? req.field({ ...c.body }).attach('file', PDF, 'file.pdf') : req;
  };

  /** One digest per table, without the logs that a refused call may still write. */
  const contents = async () => {
    const tables = await ctx.prisma.$queryRaw<{ name: string }[]>`
      SELECT quote_ident(table_schema) || '.' || quote_ident(table_name) AS name FROM information_schema.tables
      WHERE table_type = 'BASE TABLE' AND table_schema NOT IN ('pg_catalog', 'information_schema') AND table_name <> '_prisma_migrations'`;
    const out: Record<string, string> = {};
    for (const { name } of tables) {
      if (/audit|idempotency/.test(name)) continue;
      const [row] = await ctx.prisma.$queryRaw<{ digest: string }[]>`
        SELECT count(*) || ':' || coalesce(md5(string_agg(t::text, '|' ORDER BY t::text)), '') AS digest FROM ${Prisma.raw(name)} t`;
      out[name] = row.digest;
    }
    return out;
  };

  beforeAll(async () => {
    ctx = await createTestApp();
    w = await buildWorld(ctx);
    const own = (owner: Actor, stranger: Actor) => (keys: Record<string, [string[], object?, 'pdf'?]>) => {
      for (const [key, [ids, body, file]] of Object.entries(keys)) CASES[key] = { owner, stranger, ids, body, file };
    };
    const org = own(w.opA, w.opB);
    const person = own(w.travelerA, w.travelerB);
    const A = (method: Method, path: string, body?: object) => ok(w.opA, method, path, body);
    const T = (method: Method, path: string, body?: object) => ok(w.travelerA, method, path, body);

    // Travelers, packages, bookings
    const pilgrim = await A('post', '/pilgrims', { firstName: 'Owned', lastName: 'Record', passportNumber: `ISO${uniq()}` });
    const spare = await A('post', '/pilgrims', { firstName: 'Second', lastName: 'Record' });
    const archived = await A('post', '/pilgrims', { firstName: 'Archived', lastName: 'Record' });
    const toErase = await A('post', '/pilgrims', { firstName: 'Erased', lastName: 'Record' });
    for (const p of [archived, toErase]) await A('delete', `/pilgrims/${p.id}`);
    const paper = async () => {
      const res = await ctx.http().post(api(`/pilgrims/${pilgrim.id}/documents`)).set(bearer(w.opA)).field('type', 'PASSPORT').attach('file', PDF, 'p.pdf');
      expect(res.status).toBe(201);
      return res.body.data;
    };
    const [openPaper, sparePaper] = [await paper(), await paper()];
    const pkg = await A('post', '/packages', { name: `Package ${uniq()}`, type: 'UMRAH', priceAdult: 1000 });
    const booking = await A('post', '/bookings', { packageId: pkg.id, pilgrimIds: [pilgrim.id] });
    const loose = await A('post', '/bookings', { packageId: pkg.id });
    const invite = await A('post', `/pilgrims/${pilgrim.id}/account-links`, { email: w.travelerA.email });
    const link = Array.isArray(invite) ? invite[0] : invite;
    org({
      'GET /pilgrims/:id': [[pilgrim.id]],
      'PUT /pilgrims/:id': [[pilgrim.id], { firstName: 'Changed' }],
      'DELETE /pilgrims/:id': [[spare.id]],
      'POST /pilgrims/:id/restore': [[archived.id], {}],
      'DELETE /pilgrims/:id/permanent': [[toErase.id]],
      'POST /pilgrims/:id/documents': [[pilgrim.id], { type: 'PASSPORT' }, 'pdf'],
      'DELETE /pilgrims/:id/documents/:docId': [[pilgrim.id, sparePaper.id]],
      'GET /documents/traveler/:docId/url': [[openPaper.id]],
      'PUT /pilgrims/:id/family-group': [[pilgrim.id], { familyGroupId: null }],
      'POST /pilgrims/:id/bookings': [[spare.id], { bookingId: loose.id }],
      'GET /pilgrims/:pilgrimId/account-links': [[pilgrim.id]],
      'POST /pilgrims/:pilgrimId/account-links': [[spare.id], { email: `iso-${uniq()}@example.test` }],
      'POST /pilgrims/:pilgrimId/account-links/:linkId/resend': [[pilgrim.id, link.id]],
      'POST /pilgrims/:pilgrimId/account-links/:linkId/revoke': [[pilgrim.id, link.id], { reason: 'No longer needed' }],
      'GET /packages/:id': [[pkg.id]],
      'PUT /packages/:id': [[pkg.id], { name: 'Changed' }],
    });

    // Groups
    const member = await ctx.prisma.user.create({ data: { tenantId: w.tenants.opA, email: `member-${uniq()}@op-a.test`, firstName: 'Member', lastName: 'Record', status: 'ACTIVE', emailVerifiedAt: new Date() } });
    await ctx.app.get(RbacService).grantSystemRole(member.id, 'OPERATOR_STAFF');
    const group = await A('post', '/groups', { name: `Private ${uniq()}` });
    const g = (path: string, body: object) => A('post', `/groups/${group.id}/${path}`, body);
    const note = await g('notes', { title: 'Note' });
    const doc = await g('documents', { name: 'Roster', url: 'https://files.test/r.pdf' });
    const incident = await g('incidents', { type: 'MEDICAL', description: 'Fainted' });
    const post = await g('posts', { body: 'Welcome' });
    const comment = await A('post', `/groups/posts/${post.id}/comments`, { body: 'Reply' });
    const poll = await g('polls', { question: 'When?', options: ['Now', 'Later'] });
    const groupInvite = await g('invites', { inviteeEmail: w.financeA.email });
    const second = await A('post', '/groups', { name: `Second ${uniq()}` });
    org({
      'GET /groups/:id': [[group.id]],
      'PUT /groups/:id': [[group.id], { name: 'Changed' }],
      'DELETE /groups/:id': [[second.id]],
      'GET /groups/:id/members': [[group.id]],
      'POST /groups/:id/members': [[group.id], { userId: member.id }],
      'DELETE /groups/:id/members/:userId': [[group.id, member.id]],
      'POST /groups/:id/join': [[group.id], {}],
      'POST /groups/:id/leave': [[group.id], {}],
      'GET /groups/:id/invites': [[group.id]],
      'POST /groups/:id/invites': [[group.id], { inviteeEmail: `iso-${uniq()}@example.test` }],
      'POST /groups/invites/:inviteId/revoke': [[groupInvite.id]],
      'GET /groups/:id/posts': [[group.id]],
      'POST /groups/:id/posts': [[group.id], { body: 'Hello' }],
      'DELETE /groups/posts/:postId': [[post.id]],
      'GET /groups/posts/:postId/comments': [[post.id]],
      'POST /groups/posts/:postId/comments': [[post.id], { body: 'Hello' }],
      'DELETE /groups/posts/:postId/comments/:commentId': [[post.id, comment.id]],
      'GET /groups/:id/polls': [[group.id]],
      'POST /groups/:id/polls': [[group.id], { question: 'Where?', options: ['A', 'B'] }],
      'POST /groups/polls/:pollId/vote': [[poll.id], { optionIndices: [0] }],
      'POST /groups/polls/:pollId/close': [[poll.id]],
      'GET /groups/:id/notes': [[group.id]],
      'POST /groups/:id/notes': [[group.id], { title: 'New' }],
      'PUT /groups/notes/:noteId': [[note.id], { title: 'Changed' }],
      'DELETE /groups/notes/:noteId': [[note.id]],
      'GET /groups/:id/documents': [[group.id]],
      'POST /groups/:id/documents': [[group.id], { name: 'New', url: 'https://files.test/n.pdf' }],
      'DELETE /groups/documents/:documentId': [[doc.id]],
      'GET /groups/:id/related': [[group.id]],
      'POST /groups/:id/pilgrims': [[group.id], { bookingId: booking.id }],
      'GET /groups/:id/incidents': [[group.id]],
      'POST /groups/:id/incidents': [[group.id], { type: 'OTHER', description: 'Lost bag' }],
      'PUT /groups/:id/incidents/:incidentId': [[group.id, incident.id], { resolution: 'Found' }],
    });
    const personal = await g('invites', { inviteeEmail: w.travelerA.email });
    person({ 'POST /groups/invites/:inviteId/respond': [[personal.id], { accept: false }] });

    // Money
    const invoice = await A('post', '/finance/invoices', { issuedToName: 'Payer', subtotal: 500, bookingId: booking.id });
    await A('put', `/finance/invoices/${invoice.id}/issue`);
    const payment = await A('post', `/finance/invoices/${invoice.id}/payments`, { amount: 100, method: 'cash' });
    const draft = await A('post', '/finance/invoices', { issuedToName: 'Draft', subtotal: 50 });
    const intent = await A('post', '/payments/intents', { invoiceId: invoice.id, amount: 50 });
    const plan = await A('post', '/finance/budget-plans', { clientName: 'Client', travelers: 2 });
    org({
      'GET /bookings/:id': [[booking.id]],
      'PUT /bookings/:id': [[booking.id], { notes: 'Changed' }],
      'PUT /bookings/:id/status': [[booking.id], { status: 'CONFIRMED' }],
      'PUT /bookings/:id/assign-group': [[booking.id], { groupId: null }],
      'PUT /bookings/:id/assign-package': [[booking.id], { packageId: pkg.id }],
      'PUT /bookings/:id/payment': [[booking.id], { paidAmountCents: 100 }],
      'POST /bookings/:id/generate-invoice': [[loose.id], {}],
      'POST /bookings/:id/pilgrims': [[booking.id], { pilgrimId: spare.id }],
      'DELETE /bookings/:id/pilgrims/:pilgrimId': [[booking.id, pilgrim.id]],
      'POST /bookings/:id/cancel': [[loose.id], { reason: 'Not needed' }],
      'GET /finance/invoices/:id': [[invoice.id]],
      'GET /finance/invoices/:id/traveler': [[invoice.id]],
      'PUT /finance/invoices/:id': [[draft.id], { notes: 'Changed' }],
      'PUT /finance/invoices/:id/status': [[draft.id], { status: 'ISSUED' }],
      'PUT /finance/invoices/:id/issue': [[draft.id]],
      'PUT /finance/invoices/:id/void': [[draft.id]],
      'DELETE /finance/invoices/:id': [[draft.id]],
      'POST /finance/invoices/:id/payments': [[invoice.id], { amount: 10, method: 'cash' }],
      'GET /finance/payments/:id': [[payment.id]],
      'PUT /finance/payments/:id': [[payment.id], { status: 'FAILED' }],
      'POST /finance/payments/:id/refund': [[payment.id], { amount: 1 }],
      'GET /finance/budget-plans/:id': [[plan.id]],
      'PUT /finance/budget-plans/:id': [[plan.id], { clientName: 'Changed' }],
      'DELETE /finance/budget-plans/:id': [[plan.id]],
      'GET /payments/:id': [[payment.id]],
      'GET /payments/:id/transactions': [[payment.id]],
      'POST /payments/:id/refund': [[payment.id], { amount: 1 }],
      'POST /payments/intents/:id/confirm': [[intent.id ?? intent.paymentId], {}],
      'POST /payments/intents/:id/resume': [[intent.id ?? intent.paymentId], {}],
      'POST /payments/intents/:id/cancel': [[intent.id ?? intent.paymentId], {}],
    });

    // Hotels
    const hotel = await A('post', '/hotels', { name: `Hotel ${uniq()}`, city: 'MAKKAH' });
    const roomType = await A('post', `/hotels/${hotel.id}/room-types`, { name: 'Double', capacity: 'DOUBLE' });
    const room = await A('post', `/hotels/${hotel.id}/rooms`, { roomNumber: '101', roomTypeId: roomType.id });
    const allotment = await A('post', `/hotels/${hotel.id}/allotments`, { checkIn: day(10), checkOut: day(20), totalRooms: 5 });
    const stay = await A('post', '/hotels/bookings', { hotelId: hotel.id, guestName: 'Guest', checkIn: day(11), checkOut: day(12) });
    const nights = { allotmentId: allotment.id, bookingId: booking.id, checkIn: day(11), checkOut: day(12) };
    const assignment = await A('post', `/hotels/${hotel.id}/assignments`, nights);
    const emptyHotel = await A('post', '/hotels', { name: `Empty ${uniq()}`, city: 'MAKKAH' });
    org({
      'GET /hotels/bookings/:bookingId': [[stay.id]],
      'PUT /hotels/bookings/:bookingId': [[stay.id], { guestName: 'Changed' }],
      'PUT /hotels/rooms/:roomId': [[room.id], { roomNumber: '102' }],
      'DELETE /hotels/rooms/:roomId': [[room.id]],
      'PUT /hotels/room-types/:roomTypeId': [[roomType.id], { name: 'Changed' }],
      'PUT /hotels/allotments/:allotmentId': [[allotment.id], { totalRooms: 6 }],
      'GET /hotels/:id': [[hotel.id]],
      'PUT /hotels/:id': [[hotel.id], { name: 'Changed' }],
      'DELETE /hotels/:id': [[emptyHotel.id]],
      'GET /hotels/:id/room-types': [[hotel.id]],
      'POST /hotels/:id/room-types': [[hotel.id], { name: 'Single', capacity: 'SINGLE' }],
      'GET /hotels/:id/room-availability': [[hotel.id], { checkIn: day(11), checkOut: day(12) }],
      'GET /hotels/:id/rooms': [[hotel.id]],
      'POST /hotels/:id/rooms': [[hotel.id], { roomNumber: '201' }],
      'GET /hotels/:id/allotments': [[hotel.id]],
      'POST /hotels/:id/allotments': [[hotel.id], { checkIn: day(30), checkOut: day(40), totalRooms: 1 }],
      'GET /hotels/:id/assignments': [[hotel.id]],
      'POST /hotels/:id/assignments': [[hotel.id], nights],
      'DELETE /hotels/:id/assignments/:assignmentId': [[hotel.id, assignment.id]],
    });

    // Transport
    const vehicle = await A('post', '/transport/vehicles', { type: 'BUS', plateNumber: `I-${uniq()}`, capacity: 40 });
    const spareVehicle = await A('post', '/transport/vehicles', { type: 'BUS', plateNumber: `J-${uniq()}`, capacity: 40 });
    const driver = await A('post', '/transport/drivers', { firstName: 'Driver', lastName: 'One', phone: '+966500000011' });
    const spareDriver = await A('post', '/transport/drivers', { firstName: 'Driver', lastName: 'Two', phone: '+966500000012' });
    const route = await A('post', '/transport/routes', { name: 'JED MAK', originCity: 'JEDDAH', destCity: 'MAKKAH', totalSeats: 30 });
    const spareRoute = await A('post', '/transport/routes', { name: 'MAK MED', originCity: 'MAKKAH', destCity: 'MADINAH', totalSeats: 30 });
    const trip = await A('post', '/transport/assignments', { vehicleId: vehicle.id, routeId: route.id, scheduledAt: new Date(Date.now() + 86_400_000).toISOString(), passengerCount: 2 });
    org({
      'GET /transport/vehicles/:id': [[vehicle.id]],
      'PUT /transport/vehicles/:id': [[vehicle.id], { capacity: 41 }],
      'DELETE /transport/vehicles/:id': [[spareVehicle.id]],
      'POST /transport/vehicles/:id/drivers': [[vehicle.id], { driverId: driver.id }],
      'DELETE /transport/vehicles/:id/drivers/:driverId': [[vehicle.id, driver.id]],
      'GET /transport/drivers/:id': [[driver.id]],
      'PUT /transport/drivers/:id': [[driver.id], { firstName: 'Changed' }],
      'DELETE /transport/drivers/:id': [[spareDriver.id]],
      'GET /transport/routes/:id': [[route.id]],
      'PUT /transport/routes/:id': [[route.id], { totalSeats: 31 }],
      'DELETE /transport/routes/:id': [[spareRoute.id]],
      'GET /transport/assignments/:id': [[trip.id]],
      'PUT /transport/assignments/:id': [[trip.id], { passengerCount: 3 }],
      'POST /transport/assignments/:id/cancel': [[trip.id], {}],
    });

    // Visa
    const visa = await A('post', '/compliance/visas', { applicantName: 'Applicant', pilgrimId: pilgrim.id });
    const visaDoc = await A('post', `/compliance/visas/${visa.id}/documents`, { name: 'Passport', type: 'PASSPORT' });
    const file = await ctx.http().post(api(`/compliance/visas/${visa.id}/documents/${visaDoc.id}/versions`)).set(bearer(w.opA)).attach('file', PDF, 'p.pdf');
    expect(file.status).toBe(201);
    const spareVisa = await A('post', '/compliance/visas', { applicantName: 'Spare' });
    const ticket = await A('post', '/visa-requests', { subject: 'Ticket subject' });
    const spareTicket = await A('post', '/visa-requests', { subject: 'Spare ticket' });
    org({
      'GET /documents/visa/:docId/url': [[visaDoc.id]],
      'GET /compliance/visas/:id': [[visa.id]],
      'PUT /compliance/visas/:id': [[visa.id], { notes: 'Changed' }],
      'DELETE /compliance/visas/:id': [[spareVisa.id]],
      'PUT /compliance/visas/:id/submit': [[visa.id], {}],
      'PUT /compliance/visas/:id/approve': [[visa.id], { visaNumber: 'V-1' }],
      'PUT /compliance/visas/:id/reject': [[visa.id], { reason: 'Not complete' }],
      'GET /compliance/visas/:id/documents': [[visa.id]],
      'POST /compliance/visas/:id/documents': [[visa.id], { name: 'Photo' }],
      'GET /compliance/visas/:id/documents/:docId': [[visa.id, visaDoc.id]],
      'GET /compliance/visas/:id/documents/:docId/versions': [[visa.id, visaDoc.id]],
      'POST /compliance/visas/:id/documents/:docId/versions': [[visa.id, visaDoc.id], undefined, 'pdf'],
      'PUT /compliance/visas/:id/documents/:docId': [[visa.id, visaDoc.id], { notes: 'Changed' }],
      'PUT /compliance/visas/:id/documents/:docId/verify': [[visa.id, visaDoc.id], {}],
      'PUT /compliance/visas/:id/documents/:docId/reject': [[visa.id, visaDoc.id], { reason: 'Blurry' }],
      'DELETE /compliance/visas/:id/documents/:docId': [[visa.id, visaDoc.id]],
      'GET /visa-requests/:id': [[ticket.id]],
      'GET /visa-requests/:id/public-thread': [[ticket.id]],
      'PATCH /visa-requests/:id': [[ticket.id], { subject: 'Changed subject' }],
      'PUT /visa-requests/:id/assign': [[ticket.id], { assigneeId: null }],
      'PUT /visa-requests/:id/status': [[ticket.id], { status: 'IN_PROGRESS' }],
      'POST /visa-requests/:id/notes': [[ticket.id], { body: 'Note' }],
      'PUT /visa-requests/:id/escalate': [[ticket.id], { reason: 'Because it is urgent' }],
      'PUT /visa-requests/:id/resolve': [[ticket.id], { resolution: 'Done and checked' }],
      'PUT /visa-requests/:id/close': [[ticket.id], {}],
      'PUT /visa-requests/:id/reopen': [[ticket.id], { reason: 'Because it came back' }],
      'DELETE /visa-requests/:id': [[spareTicket.id]],
    });

    // Marketplace: opA sells, travelerA buys
    const vendor = await A('post', '/marketplace/vendors', { name: `Seller ${uniq()}`, type: 'HOTEL' });
    const listing = await A('post', '/marketplace/listings', { title: `Listing ${uniq()}`, category: 'hotel_room', priceFrom: 250, pricingModel: 'PER_PERSON' });
    await ok(w.superAdmin, 'put', `/admin/listings/${listing.id}/approve`, {});
    await ok(w.travelerA, 'post', `/marketplace/listings/${listing.id}/inquiries`, { message: 'Is it free?' });
    // The organization may have several seller profiles; the rating goes to the one that sells this listing.
    const { vendorId: sellerId } = await ctx.prisma.listing.findUniqueOrThrow({ where: { id: listing.id } });
    const inquiry = (await ctx.prisma.listingInquiry.findFirstOrThrow({ where: { listingId: listing.id } }));
    const sale = await T('post', `/marketplace/listings/${listing.id}/bookings`, { partySize: 1, customerName: 'Buyer' });
    const checkoutSale = await T('post', `/marketplace/listings/${listing.id}/bookings`, { partySize: 1, customerName: 'Buyer' });
    await A('put', `/marketplace/bookings/${checkoutSale.id}`, { status: 'CONFIRMED' }).catch(() => undefined);
    const checkout = await T('post', '/payments/checkout', { listingBookingId: checkoutSale.id });
    const spareListing = await A('post', '/marketplace/listings', { title: `Spare ${uniq()}`, category: 'hotel_room', priceFrom: 250 });
    const quote = await ok(w.hotelA, 'post', '/marketplace/quotes', { listingId: listing.id, requestedPax: 2 });
    org({
      'GET /marketplace/listings/mine/:id': [[listing.id]],
      'PUT /marketplace/listings/:id': [[listing.id], { title: 'Changed title' }],
      'DELETE /marketplace/listings/:id': [[spareListing.id]],
      'GET /marketplace/listings/:id/inquiries': [[listing.id]],
      'PUT /marketplace/inquiries/:id': [[inquiry.id], { response: 'Yes' }],
      'GET /marketplace/listings/:id/bookings': [[listing.id]],
      'PUT /marketplace/bookings/:id': [[sale.id], { notes: 'Changed' }],
      'PUT /marketplace/vendors/:id': [[vendor.id], { city: 'Makkah' }],
      'PUT /marketplace/quotes/:id': [[quote.id], { offeredPriceCents: 1000 }],
    });
    own(w.hotelA, w.opB)({
      'PUT /marketplace/quotes/:id/accept': [[quote.id], {}],
      'PUT /marketplace/quotes/:id/reject': [[quote.id], {}],
    });
    const wish = async () => {
      const request = await T('post', '/marketplace/requests', { serviceType: 'HOTEL', title: `Stay ${uniq()}`, travelers: 2 });
      return { request, offer: await ok(w.hotelA, 'post', `/marketplace/requests/${request.id}/offers`, { priceCents: 50_000 }) };
    };
    const [r1, r2, r3] = [await wish(), await wish(), await wish()];
    person({
      'POST /marketplace/bookings/:id/cancel': [[sale.id], { reason: 'Plans changed' }],
      'POST /marketplace/vendors/:id/ratings': [[sellerId], { rating: 5, bookingId: sale.id }],
      'GET /payments/checkout/:id': [[checkout.id ?? checkout.paymentId]],
      'POST /payments/checkout/:id/sandbox-complete': [[checkout.id ?? checkout.paymentId], {}],
      // After the payment above: there is no receipt before anything is paid.
      'GET /payments/receipts/:listingBookingId': [[checkoutSale.id]],
      'GET /marketplace/requests/:id': [[r1.request.id]],
      'POST /marketplace/requests/:id/offers/:offerId/accept': [[r1.request.id, r1.offer.id], {}],
      'POST /marketplace/requests/:id/offers/:offerId/reject': [[r2.request.id, r2.offer.id], {}],
      'POST /marketplace/requests/:id/offers/:offerId/convert-to-booking': [[r1.request.id, r1.offer.id], {}],
      'POST /marketplace/requests/:id/close': [[r3.request.id], {}],
    });

    // Social and personal records
    // A social account is created on first use, which is not a change by the refused call.
    for (const a of [w.travelerB, w.opB]) await ok(a, 'get', '/social/accounts/me');
    const privatePost = await T('post', '/social/posts', { content: `Private ${uniq()}`, visibility: 'FOLLOWER_SET' });
    const reply = await T('post', `/social/posts/${privatePost.id}/comments`, { content: 'Mine' });
    const talk = await T('post', '/social/conversations/open', { recipientUserId: w.hotelA.id });
    await ctx.prisma.connection.deleteMany({ where: { OR: [{ requesterId: w.visaA.id, recipientId: w.travelerA.id }, { requesterId: w.travelerA.id, recipientId: w.visaA.id }, { requesterId: w.visaB.id, recipientId: w.travelerA.id }, { requesterId: w.travelerA.id, recipientId: w.visaB.id }] } });
    const asked = await ok(w.visaA, 'post', '/connections/request', { recipientId: w.travelerA.id });
    const askedToo = await ok(w.visaB, 'post', '/connections/request', { recipientId: w.travelerA.id });
    const image = await ctx.http().post(api('/uploads')).set(bearer(w.travelerA)).attach('file', PNG, 'a.png');
    expect(image.status).toBe(201);
    const invited = await A('post', `/pilgrims/${spare.id}/account-links`, { email: w.travelerA.email }).then((x) => (Array.isArray(x) ? x[0] : x));
    await T('post', '/travelers/me/links/accept', { token: tokenFromMail(ctx.mails.filter((m) => m.to === w.travelerA.email).at(-1)!.text) });
    const billed = await A('post', '/finance/invoices', { issuedToName: 'Second Record', subtotal: 50, pilgrimId: spare.id });
    await A('put', `/finance/invoices/${billed.id}/issue`);
    person({
      'GET /travelers/me/invoices/:invoiceId': [[billed.id]],
      'GET /social/posts/:id': [[privatePost.id]],
      'PUT /social/posts/:id': [[privatePost.id], { content: 'Changed' }],
      'DELETE /social/posts/:id': [[privatePost.id]],
      'GET /social/posts/:id/comments': [[privatePost.id]],
      'POST /social/posts/:id/comments': [[privatePost.id], { content: 'Hello' }],
      'PUT /social/posts/:id/comments/:commentId': [[privatePost.id, reply.id], { content: 'Changed' }],
      'DELETE /social/posts/:id/comments/:commentId': [[privatePost.id, reply.id]],
      'POST /social/posts/:id/react': [[privatePost.id], { type: 'LIKE' }],
      'POST /social/posts/:id/save': [[privatePost.id], {}],
      'GET /social/conversations/:id/messages': [[talk.id]],
      'POST /social/conversations/:id/messages': [[talk.id], { body: 'Hello' }],
      'POST /connections/:id/accept': [[asked.id], {}],
      'POST /connections/:id/reject': [[askedToo.id], {}],
      'DELETE /uploads/:id': [[image.body.data.id]],
      'DELETE /travelers/me/links/:linkId': [[invited.id]],
    });

    // The organization itself
    const evidence = await ctx.http().post(api('/documents/kyc')).set(bearer(w.opA)).attach('file', PDF, 'licence.pdf');
    await ctx.prisma.tenantKyc.deleteMany({ where: { tenantId: w.tenants.opA } });
    const change = await A('post', '/tenants/me/changes', { name: `Renamed ${uniq()}`, documents: [evidence.body.data] });
    const role = async (name: string) => (await ctx.prisma.role.findFirstOrThrow({ where: { tenantId: null, name } })).id;
    const waiting = await A('post', '/organization/members/invitations', { email: `iso-${uniq()}@example.test`, roleId: await role('OPERATOR_STAFF') });
    org({
      'GET /documents/kyc/:kycId/:index/url': [[change.id, '0']],
      'DELETE /tenants/me/changes/:id': [[change.id]],
      'DELETE /rbac/assign/:userId/:roleId': [[member.id, await role('OPERATOR_STAFF')]],
      'POST /organization/members/:userId/roles': [[member.id], { roleId: await role('FINANCE_MANAGER') }],
      'DELETE /organization/members/:userId/roles/:roleId': [[member.id, await role('FINANCE_MANAGER')]],
      'DELETE /organization/members/invitations/:id': [[waiting.id]],
      'DELETE /organization/members/:userId': [[member.id]],
    });

    withIds = ctx.app.get(AccessPolicyCheck).inventory()
      .map((r) => `${r.method} ${r.path.replace(/(.)\/$/, '$1')}`)
      // Public endpoints have no owner, and platform endpoints are refused to every organization (access-matrix).
      .filter((k) => k.includes(':') && !(k in PUBLIC) && ROLES[k] !== 'super');
  });
  afterAll(async () => {
    // The other files share this database and these accounts.
    await ctx?.prisma.connection.deleteMany({ where: { OR: [{ requesterId: w.travelerA.id }, { recipientId: w.travelerA.id }] } });
    await ctx?.close();
  });

  it('covers every endpoint that takes a record id', () => {
    const known = [...Object.keys(CASES), ...Object.keys(OPEN_BY_DESIGN)];
    expect(withIds.filter((k) => !known.includes(k)), 'add a case, or say in OPEN_BY_DESIGN why it needs none').toEqual([]);
    expect(known.filter((k) => !withIds.includes(k)), 'these no longer exist').toEqual([]);
  });

  it('a stranger is refused each time, and nothing stored changes', async () => {
    const before = await contents();
    const mails = ctx.mails.length;
    const problems: string[] = [];
    for (const key of Object.keys(CASES)) {
      const res = await run(key, 'stranger');
      if (key in ANSWERS_NOTHING && res.status < 300) expect(res.body.data, key).toEqual(ANSWERS_NOTHING[key]);
      else if (![403, 404].includes(res.status)) problems.push(`${key} -> ${res.status} ${JSON.stringify(res.body).slice(0, 200)}`);
    }
    expect(problems).toEqual([]);
    const after = await contents();
    expect(Object.keys(after).filter((t) => after[t] !== before[t]), 'tables a refused call changed').toEqual([]);
    expect(ctx.mails.length).toBe(mails);
  }, 300_000);

  // Runs last: these calls really change and delete the records.
  it('the owner is let in with the same calls', async () => {
    // Deletions last, inner records before the ones that hold them, the member after everything of theirs.
    const depth = (k: string) => (k === 'DELETE /organization/members/:userId' ? 2 : k.startsWith('DELETE') ? 1 : 0);
    const problems: string[] = [];
    for (const key of Object.keys(CASES).sort((a, b) => depth(a) - depth(b) || (depth(a) ? b.length - a.length : 0))) {
      const res = await run(key, 'owner');
      // A 409 or a state error is still the owner's own record answering.
      if ([401, 403, 404].includes(res.status) || res.status >= 500) problems.push(`${key} -> ${res.status} ${JSON.stringify(res.body).slice(0, 200)}`);
      if (res.status === 400 && Array.isArray(res.body?.error?.message)) problems.push(`${key} has an invalid body: ${JSON.stringify(res.body).slice(0, 200)}`);
    }
    expect(problems).toEqual([]);
  }, 300_000);
});
