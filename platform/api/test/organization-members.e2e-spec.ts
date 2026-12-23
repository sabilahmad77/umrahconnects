import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as bcrypt from 'bcryptjs';
import { api, createTestApp, TestContext, tokenFromMail } from './app';
import { Actor, bearer, buildWorld, PASSWORD, World } from './fixtures';
import { RbacService } from '../src/modules/rbac/rbac.service';

/** An organization's team: inviting people, joining, and making someone else administrator. */
const uniq = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
type Method = 'get' | 'post' | 'delete';

describe('organization members and invitations', () => {
  let ctx: TestContext;
  let w: World;

  const call = (a: Actor, method: Method, path: string, body?: Record<string, unknown>) => {
    const req = ctx.http()[method](api(path)).set(bearer(a));
    return body !== undefined ? req.send(body) : req;
  };
  const list = async (a: Actor) => {
    const res = await call(a, 'get', '/organization/members');
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return res.body.data;
  };
  const role = async (name: string) => (await ctx.prisma.role.findFirstOrThrow({ where: { tenantId: null, name } })).id;
  const login = async (email: string) => ctx.http().post(api('/auth/login')).send({ email, password: PASSWORD });
  const traveler = async (verified = true): Promise<Actor> => {
    const email = `joiner-${uniq()}@people.test`;
    const u = await ctx.prisma.user.create({
      data: {
        tenantId: w.tenants.community, email, passwordHash: await bcrypt.hash(PASSWORD, 4), firstName: 'Joining', lastName: 'Person',
        status: 'ACTIVE', emailVerifiedAt: verified ? new Date() : null,
      },
    });
    await ctx.app.get(RbacService).grantSystemRole(u.id, 'PILGRIM');
    const res = await login(email);
    return { id: u.id, email, tenantId: w.tenants.community, token: res.body.data.accessToken, refreshToken: '' };
  };
  const invite = async (by: Actor, email: string, roleName: string) => {
    const res = await call(by, 'post', '/organization/members/invitations', { email, roleId: await role(roleName) });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const mail = [...ctx.mails].reverse().find((m) => m.to === email.toLowerCase())!;
    return { id: res.body.data.id as string, token: tokenFromMail(mail.text), mail, body: res.body };
  };
  const answer = (a: Actor, action: 'preview' | 'accept' | 'decline', token: string) => call(a, 'post', `/organization-invitations/${action}`, { token });

  beforeAll(async () => {
    ctx = await createTestApp();
    w = await buildWorld(ctx);
    await ctx.prisma.organizationInvitation.deleteMany({});
  });
  afterAll(async () => ctx?.close());

  it('an administrator invites, the person joins with that role, and is then made administrator', async () => {
    const person = await traveler();
    const sent = await invite(w.opA, person.email.toUpperCase(), 'OPERATOR_STAFF');
    expect(sent.mail.text).toContain('http://web.test/join-organization?token=');
    expect(JSON.stringify(sent.body)).not.toContain(sent.token);
    expect((await ctx.prisma.organizationInvitation.findUniqueOrThrow({ where: { id: sent.id } })).tokenHash).not.toBe(sent.token);
    expect((await list(w.opA)).invitations.map((i: any) => i.email)).toContain(person.email);

    const preview = await answer(person, 'preview', sent.token);
    expect(preview.body.data).toMatchObject({ organization: { name: 'fx-operator-a' }, role: { label: 'Operator Staff' } });

    const joined = await answer(person, 'accept', sent.token);
    expect(joined.status, JSON.stringify(joined.body)).toBe(200);
    // The old session named the traveler community; it is over.
    expect((await call(person, 'get', '/auth/me')).status).toBe(401);
    const again = await login(person.email);
    const member = { ...person, token: again.body.data.accessToken, tenantId: w.tenants.opA };
    expect(await ctx.app.get(RbacService).getUserPermissions(person.id, w.tenants.opA)).not.toContain('core:role:manage');
    // Used once: the row is gone.
    expect(await ctx.prisma.organizationInvitation.count({ where: { id: sent.id } })).toBe(0);
    expect((await answer(member, 'accept', sent.token)).status).toBe(404);

    let row = (await list(w.opA)).members.find((m: any) => m.id === person.id);
    expect(row).toMatchObject({ email: person.email, isAdministrator: false, isYou: false });

    // A member who is not an administrator sees the team but changes nothing.
    const seen = await list(member);
    expect(seen).toMatchObject({ canManage: false, roles: [], invitations: [] });
    const adminRole = await role('OPERATOR_ADMIN');
    expect((await call(member, 'post', `/organization/members/${person.id}/roles`, { roleId: adminRole })).status).toBe(403);
    expect((await call(member, 'post', '/organization/members/invitations', { email: 'x@y.test', roleId: adminRole })).status).toBe(403);

    expect((await call(w.opA, 'post', `/organization/members/${person.id}/roles`, { roleId: adminRole })).status).toBe(200);
    row = (await list(w.opA)).members.find((m: any) => m.id === person.id);
    expect(row.isAdministrator).toBe(true);
    // The new administrator can manage in turn, but not drop their own role.
    expect((await list(member)).canManage).toBe(true);
    expect((await call(member, 'delete', `/organization/members/${person.id}/roles/${adminRole}`)).status).toBe(400);
    expect((await call(w.opA, 'delete', `/organization/members/${person.id}/roles/${adminRole}`)).status).toBe(200);
  });

  it('a visa agency can add an administrator too, though its administrators hold no role capability', async () => {
    const person = await traveler();
    const before = await list(w.visaA);
    expect(before).toMatchObject({ canManage: true, administratorRole: 'VISA_OFFICER' });
    expect(before.roles.map((r: any) => r.name)).toContain('VISA_OFFICER');
    const sent = await invite(w.visaA, person.email, 'VISA_OFFICER');
    expect((await answer(person, 'accept', sent.token)).status).toBe(200);
    expect((await list(w.visaA)).members.find((m: any) => m.id === person.id).isAdministrator).toBe(true);
  });

  it('only the verified owner of the invited address, in a traveler account, can use the link', async () => {
    const person = await traveler();
    const { token } = await invite(w.opA, person.email, 'OPERATOR_STAFF');
    expect((await answer(w.travelerB, 'accept', token)).body.error.code).toBe('INVITATION_EMAIL_MISMATCH');
    await ctx.prisma.user.update({ where: { id: person.id }, data: { emailVerifiedAt: null } });
    expect((await answer(person, 'accept', token)).body.error.code).toBe('EMAIL_NOT_VERIFIED');

    const inOtherOrg = await invite(w.opA, w.opB.email, 'OPERATOR_STAFF');
    expect((await answer(w.opB, 'accept', inOtherOrg.token)).body.error.code).toBe('ALREADY_IN_ORGANIZATION');
    for (const bad of ['', 'x', 'A'.repeat(43)]) expect((await answer(person, 'preview', bad)).status).toBe(404);
  });

  it('inviting again replaces the link, and expired, withdrawn and declined links stop working', async () => {
    const person = await traveler();
    const first = await invite(w.opA, person.email, 'OPERATOR_STAFF');
    const tooSoon = await call(w.opA, 'post', '/organization/members/invitations', { email: person.email, roleId: await role('OPERATOR_STAFF') });
    expect(tooSoon.status).toBe(429);
    const age = () => ctx.prisma.organizationInvitation.updateMany({ where: { invitedEmail: person.email }, data: { lastSentAt: new Date(Date.now() - 120_000) } });
    await age();
    const second = await invite(w.opA, person.email, 'FINANCE_MANAGER');
    expect(second.id).toBe(first.id);
    expect((await answer(person, 'preview', first.token)).status).toBe(404);
    expect((await answer(person, 'preview', second.token)).body.data.role.label).toBe('Finance Manager');

    await ctx.prisma.organizationInvitation.update({ where: { id: second.id }, data: { expiresAt: new Date(Date.now() - 1000) } });
    expect((await answer(person, 'accept', second.token)).status).toBe(404);

    await age();
    const third = await invite(w.opA, person.email, 'OPERATOR_STAFF');
    expect((await call(w.opB, 'delete', `/organization/members/invitations/${third.id}`)).status).toBe(404);
    expect((await call(w.opA, 'delete', `/organization/members/invitations/${third.id}`)).status).toBe(200);
    expect((await answer(person, 'accept', third.token)).status).toBe(404);

    const fourth = await invite(w.opA, person.email, 'OPERATOR_STAFF');
    expect((await answer(person, 'decline', fourth.token)).status).toBe(200);
    expect((await answer(person, 'accept', fourth.token)).status).toBe(404);
    expect((await ctx.prisma.user.findUniqueOrThrow({ where: { id: person.id } })).tenantId).toBe(w.tenants.community);
  });

  it('an invitation ends with the access of whoever sent it', async () => {
    const sender = await traveler();
    const toSender = await invite(w.opB, sender.email, 'OPERATOR_ADMIN');
    expect((await answer(sender, 'accept', toSender.token)).status).toBe(200);
    const signedIn = { ...sender, token: (await login(sender.email)).body.data.accessToken };
    const person = await traveler();
    const { token } = await invite(signedIn, person.email, 'OPERATOR_ADMIN');
    expect((await call(w.opB, 'delete', `/organization/members/${sender.id}/roles/${await role('OPERATOR_ADMIN')}`)).status).toBe(200);
    expect((await answer(person, 'accept', token)).status).toBe(404);
  });

  it('two answers at the same moment join once', async () => {
    const person = await traveler();
    const { token } = await invite(w.opA, person.email, 'OPERATOR_STAFF');
    const statuses = (await Promise.all([answer(person, 'accept', token), answer(person, 'accept', token)])).map((r) => r.status);
    expect(statuses.filter((s) => s === 200)).toHaveLength(1);
    expect(await ctx.prisma.userRole.count({ where: { userId: person.id } })).toBe(1);
  });

  it('nobody can give, invite with, or take away a role wider than their own', async () => {
    // A hotel manager working inside an agency holds core:role:manage but not the agency's own role.
    const manager = await traveler();
    const { token } = await invite(w.opA, manager.email, 'HOTEL_MANAGER');
    expect((await answer(manager, 'accept', token)).status).toBe(200);
    const signedIn = { ...manager, token: (await login(manager.email)).body.data.accessToken };
    const adminRole = await role('OPERATOR_ADMIN');
    expect((await list(signedIn)).roles.map((r: any) => r.name)).not.toContain('OPERATOR_ADMIN');
    expect((await call(signedIn, 'post', '/organization/members/invitations', { email: `a-${uniq()}@x.test`, roleId: adminRole })).status).toBe(403);
    expect((await call(signedIn, 'delete', `/organization/members/${w.opA.id}/roles/${adminRole}`)).status).toBe(403);
    expect((await call(signedIn, 'delete', `/rbac/assign/${w.opA.id}/${adminRole}`)).status).toBe(403);
    expect((await call(w.opA, 'post', '/organization/members/invitations', { email: `b-${uniq()}@x.test`, roleId: await role('SUPER_ADMIN') })).status).toBe(403);
  });

  it('travelers have no member list, and organizations never see or change each other', async () => {
    expect((await call(w.travelerA, 'get', '/organization/members')).status).toBe(403);
    expect((await list(w.opB)).members.map((m: any) => m.id)).not.toContain(w.opA.id);
    expect((await call(w.opB, 'post', `/organization/members/${w.staffA.id}/roles`, { roleId: await role('OPERATOR_STAFF') })).status).toBe(404);
    const dup = await call(w.opA, 'post', '/organization/members/invitations', { email: w.staffA.email, roleId: await role('OPERATOR_STAFF') });
    expect(dup.body.error.code).toBe('ALREADY_A_MEMBER');
  });
});
