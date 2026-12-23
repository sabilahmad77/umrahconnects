import { Controller, Get, Module } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { api, createTestApp, TestContext } from './app';
import { Actor, bearer, buildWorld, World } from './fixtures';
import { AccessPolicyCheck, RoutePolicy } from '../src/modules/rbac/access-policy.check';
import { AnyAuthenticated } from '../src/common/decorators/access.decorator';
import { PUBLIC, ROLE_NAMES, RoleName, ROLES, SIGNED_IN, WHILE_PENDING } from './support/access-matrix';

/**
 * Calls every endpoint of the API as a visitor, as each role and as accounts that lost
 * access, and compares the answers with support/access-matrix.ts. Bodies are empty and ids
 * do not exist: only whether the caller is let in matters here.
 */

@Controller({ path: 'matrix-probe', version: '1' })
class UndeclaredController {
  @Get()
  probe() {
    return {};
  }
}
@Module({ controllers: [UndeclaredController] })
class UndeclaredModule {}

@Controller({ path: 'matrix-probe', version: '1' })
@AnyAuthenticated()
class UnlistedController {
  @Get()
  probe() {
    return {};
  }
}
@Module({ controllers: [UnlistedController] })
class UnlistedModule {}

type Method = 'get' | 'post' | 'put' | 'patch' | 'delete';
const LISTED = { ...PUBLIC, ...SIGNED_IN, ...ROLES };
const keyOf = (r: RoutePolicy) => `${r.method} ${r.path.replace(/(.)\/$/, '$1')}`;
const unlisted = (routes: RoutePolicy[]) => routes.map(keyOf).filter((k) => !(k in LISTED));

/** The service checks the caller after the body, so these need one that passes the input checks. */
const bodiesFor = (caller: { email: string; roleId: string }): Record<string, object> => ({
  // Inviting yourself is a conflict, so nothing is sent.
  'POST /organization/members/invitations': caller,
  'POST /organization/members/:userId/roles': { roleId: caller.roleId },
});

/** These end the caller's session, so they run after everything else. */
const LAST = ['DELETE /auth/me', 'POST /auth/logout-all'];
const ordered = (keys: string[]) => [...keys.filter((k) => !LAST.includes(k)), ...LAST.filter((k) => keys.includes(k))];

describe('who may use each endpoint', () => {
  let ctx: TestContext;
  let w: World;
  let routes: RoutePolicy[];
  let actors: Record<RoleName, Actor>;

  beforeAll(async () => {
    ctx = await createTestApp();
    w = await buildWorld(ctx);
    routes = ctx.app.get(AccessPolicyCheck).inventory();
    actors = {
      super: w.superAdmin, admin: w.opA, staff: w.staffA, finance: w.financeA,
      hotel: w.hotelA, transport: w.transportA, visa: w.visaA, traveler: w.travelerA,
    };
  });
  afterAll(async () => ctx?.close());

  const call = (key: string, token?: string, bodies: Record<string, object> = {}) => {
    const [method, path] = key.split(' ');
    const url = path.replace(/:(\w+)/g, (_, name) => (name === 'index' ? '0' : randomUUID()));
    const req = ctx.http()[method.toLowerCase() as Method](api(url));
    if (token) req.set({ Authorization: `Bearer ${token}` });
    return method === 'GET' || method === 'DELETE' ? req : req.send(bodies[key] ?? {});
  };
  /** Calls every key and returns the ones whose status is not the expected one. */
  const wrong = async (keys: string[], token: string | undefined, right: (status: number, key: string) => boolean, bodies?: Record<string, object>) => {
    const bad: string[] = [];
    for (const key of ordered(keys)) {
      const { status } = await call(key, token, bodies);
      if (!right(status, key)) bad.push(`${key} -> ${status}`);
    }
    return bad;
  };
  const signedInKeys = [...Object.keys(SIGNED_IN), ...Object.keys(ROLES)];

  describe('the list is complete', () => {
    it('names every endpoint, in the same way the code does, and no endpoint that is gone', () => {
      expect(unlisted(routes), 'add these to support/access-matrix.ts and state who may use them').toEqual([]);
      const live = new Set(routes.map(keyOf));
      expect(Object.keys(LISTED).filter((k) => !live.has(k)), 'these no longer exist').toEqual([]);
      const kind = { public: PUBLIC, authenticated: SIGNED_IN, permissions: ROLES, none: {} };
      expect(routes.filter((r) => !(keyOf(r) in kind[r.policy])).map((r) => `${keyOf(r)} is ${r.policy} in the code`)).toEqual([]);
    });

    it('covers every route the server really answers, not only the ones the policy check finds', () => {
      const stack: any[] = (ctx.app.getHttpAdapter().getInstance() as any)._router.stack;
      const served = stack.filter((l) => l.route).flatMap((l) =>
        Object.keys(l.route.methods).map((m) => `${m.toUpperCase()} ${String(l.route.path).replace(/^\/api\/v1/, '').replace(/(.)\/$/, '$1')}`));
      expect(served.length).toBeGreaterThan(300);
      expect(served.filter((k) => !(k in LISTED))).toEqual([]);
    });

    it('uses known role names only', () => {
      for (const [key, who] of Object.entries(ROLES)) {
        expect(who.split(' ').every((r) => (ROLE_NAMES as readonly string[]).includes(r)), key).toBe(true);
      }
    });

    it('stops the server when an endpoint has no access rule', async () => {
      await expect(createTestApp({ imports: [UndeclaredModule] })).rejects.toThrow(/GET \/matrix-probe\/ .*declares no access policy/);
    });

    it('notices an endpoint that has a rule in the code but is not on the list', async () => {
      const other = await createTestApp({ imports: [UnlistedModule] });
      try {
        expect(unlisted(other.app.get(AccessPolicyCheck).inventory())).toEqual(['GET /matrix-probe']);
      } finally {
        await other.close();
      }
    });
  });

  it('a visitor who is not signed in is refused everywhere except the public endpoints', async () => {
    expect(await wrong(signedInKeys, undefined, (s) => s === 401)).toEqual([]);
    expect(await wrong(signedInKeys, 'not-a-token', (s) => s === 401)).toEqual([]);
  });

  describe('accounts that lost access', () => {
    const refusedEverywhere = async (a: Actor) => {
      expect((await ctx.http().get(api('/auth/me')).set(bearer(a))).status, 'the account must be refused for the state under test').toBe(401);
      expect(await wrong(signedInKeys, a.token, (s) => s === 401)).toEqual([]);
    };

    it.each(['SUSPENDED', 'CHURNED'] as const)('every endpoint refuses the administrator of a %s organization', async (status) => {
      await ctx.prisma.tenant.update({ where: { id: w.opB.tenantId }, data: { status } });
      try {
        await refusedEverywhere(w.opB);
      } finally {
        await ctx.prisma.tenant.update({ where: { id: w.opB.tenantId }, data: { status: 'ACTIVE' } });
      }
    });

    it.each(['LOCKED', 'INACTIVE'] as const)('every endpoint refuses a %s account, also a platform administrator', async (status) => {
      for (const a of [w.opB, w.superAdmin]) {
        await ctx.prisma.user.update({ where: { id: a.id }, data: { status } });
        try {
          await refusedEverywhere(a);
        } finally {
          await ctx.prisma.user.update({ where: { id: a.id }, data: { status: 'ACTIVE' } });
        }
      }
    });

    it('an organization waiting for approval reaches only what it needs to finish', async () => {
      await ctx.prisma.tenant.update({ where: { id: w.opB.tenantId }, data: { status: 'KYC_SUBMITTED' } });
      try {
        const keys = signedInKeys.filter((k) => !LAST.includes(k));
        expect(await wrong(keys, w.opB.token, (s, k) => (WHILE_PENDING.includes(k) ? s !== 401 : s === 401))).toEqual([]);
      } finally {
        await ctx.prisma.tenant.update({ where: { id: w.opB.tenantId }, data: { status: 'ACTIVE' } });
      }
    });
  });

  // Runs last: it ends each account's own session.
  it.each(ROLE_NAMES)('%s is let in where the list says so, and refused everywhere else', async (role) => {
    const { id, email, token } = actors[role];
    const { roleId } = await ctx.prisma.userRole.findFirstOrThrow({ where: { userId: id } });
    const may = (key: string) => (key in SIGNED_IN ? !(role === 'super' && key === 'DELETE /auth/me') : ROLES[key].split(' ').includes(role));
    // 503: Google sign-in is not set up in tests, which is only reported to a caller who was let in.
    const letIn = (s: number) => ![401, 403].includes(s) && (s < 500 || s === 503);
    expect(await wrong(signedInKeys, token, (s, k) => (may(k) ? letIn(s) : s === 403), bodiesFor({ email, roleId }))).toEqual([]);
  });
});
