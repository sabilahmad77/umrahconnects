/**
 * What a signed-in account may open on mobile, decided from the server profile
 * (`GET /auth/me`): its `permissions` list and its organization, never from a
 * role the user picked on the device.
 *
 * Mirrors apps/web/lib/workspace-access.ts (ROUTE_RULES / layoutFor). It only
 * decides what is worth showing; every API route re-checks its own capability
 * and answers 403, which screens render as a deliberate "no access" state.
 * Fails closed: without a permission list nothing privileged is offered.
 *
 * Pure (no React Native imports) so it can be unit tested with node.
 */
export type DashboardType = 'operator' | 'hotel' | 'transport' | 'compliance' | 'finance' | 'admin' | 'pilgrim';
export type WorkspaceKind = 'platform' | 'traveler' | 'organization';

/** The subset of `GET /auth/me` the app relies on. */
export interface Profile {
  id: string;
  email: string | null;
  firstName?: string | null;
  lastName?: string | null;
  roles: string[];
  permissions: string[];
  tenantId: string;
  tenantType: string;
  tenantStatus: string;
  tenant: { id: string; name: string; slug: string; type: string; status: string } | null;
  emailVerified?: boolean;
  hasPassword?: boolean;
  /** Joined without being asked for the terms: the app asks before anything else. */
  termsRequired?: boolean;
}

export const COMMUNITY_ORGANIZATION_SLUG = 'umrah-connect-travelers';
export const PENDING_ORGANIZATION_STATUSES = ['PENDING_KYC', 'KYC_SUBMITTED', 'KYC_REJECTED', 'KYC_APPROVED'];

/** Mobile modules and the capability rule each needs (same rules as the web route of the same area). */
export type ModuleKey =
  | 'dashboard' | 'pilgrims' | 'bookings' | 'packages' | 'groups' | 'hotels' | 'transport' | 'compliance'
  | 'finance' | 'payments' | 'reports' | 'financeReports' | 'marketplace' | 'myBookings' | 'myTrips' | 'requests' | 'receivedBookings' | 'myListings'
  | 'social' | 'myGroups' | 'messages' | 'notifications' | 'settings';

interface Rule {
  all?: string[];
  audience?: WorkspaceKind[];
  /** Any signed-in account whose organization is active. */
  authenticated?: boolean;
  always?: boolean;
}

export const MODULE_RULES: Readonly<Record<ModuleKey, Rule>> = {
  settings: { always: true },
  notifications: { authenticated: true },
  dashboard: { authenticated: true },
  pilgrims: { all: ['crm:pilgrim:read'] },
  groups: { all: ['crm:pilgrim:read'] },
  bookings: { all: ['booking:booking:read'] },
  packages: { all: ['booking:package:read'] },
  hotels: { all: ['hotel:allotment:read'] },
  transport: { all: ['transport:vehicle:read'] },
  compliance: { all: ['visa:application:read'] },
  finance: { all: ['finance:invoice:read'] },
  payments: { all: ['finance:invoice:read', 'finance:payment:read'] },
  reports: { all: ['reporting:report:read'] },
  financeReports: { all: ['finance:report:read'] },
  marketplace: { all: ['marketplace:listing:read'] },
  myBookings: { all: ['marketplace:listing:read'], audience: ['traveler', 'organization'] },
  myTrips: { all: ['marketplace:listing:read'], audience: ['traveler'] },
  requests: { all: ['marketplace:listing:read'] },
  myListings: { all: ['marketplace:listing:read', 'marketplace:listing:manage'] },
  receivedBookings: { all: ['marketplace:listing:read', 'marketplace:listing:manage'] },
  social: { all: ['social:post:read'] },
  // The API decides per group: the organization that runs it, or its members.
  myGroups: { authenticated: true },
  messages: { all: ['social:post:read'] },
};

export function hasCapability(profile: Pick<Profile, 'permissions'> | null | undefined, capability: string): boolean {
  return !!profile && Array.isArray(profile.permissions) && profile.permissions.includes(capability);
}

export function workspaceKind(profile: Pick<Profile, 'tenantType' | 'permissions' | 'tenant'>): WorkspaceKind {
  const platformCapability = Array.isArray(profile.permissions) && profile.permissions.some((p) => p.startsWith('platform:'));
  if (profile.tenantType === 'PLATFORM' && platformCapability) return 'platform';
  if (profile.tenant?.slug === COMMUNITY_ORGANIZATION_SLUG) return 'traveler';
  return 'organization';
}

export function isPendingOrganization(profile: Pick<Profile, 'tenantStatus'> | null | undefined): boolean {
  return !!profile?.tenantStatus && PENDING_ORGANIZATION_STATUSES.includes(profile.tenantStatus);
}

export function canOpen(profile: Profile | null | undefined, key: ModuleKey): boolean {
  if (!profile || !Array.isArray(profile.permissions)) return false;
  const rule = MODULE_RULES[key];
  if (!rule) return false;
  if (rule.always) return true;
  if (isPendingOrganization(profile)) return false;
  if (rule.authenticated) return true;
  const kind = workspaceKind(profile);
  // Platform accounts administer the platform on the web; organization modules are not theirs.
  if (kind === 'platform') return false;
  if (rule.audience && !rule.audience.includes(kind)) return false;
  return (rule.all ?? []).every((c) => profile.permissions.includes(c));
}

/** The capability each organization dashboard reads its figures with. */
const DASHBOARD_CAPABILITY: Readonly<Record<'operator' | 'hotel' | 'transport' | 'compliance' | 'finance', string>> = {
  operator: 'crm:pilgrim:read',
  hotel: 'hotel:allotment:read',
  transport: 'transport:vehicle:read',
  compliance: 'visa:application:read',
  finance: 'finance:report:read',
};

/** Server role codes → organization dashboard (presentation only, as on the web). */
function dashboardFromServerRoles(roles: string[]): keyof typeof DASHBOARD_CAPABILITY | null {
  const r = roles.map((x) => x.toUpperCase());
  if (r.some((x) => x.includes('HOTEL'))) return 'hotel';
  if (r.some((x) => x.includes('TRANSPORT'))) return 'transport';
  if (r.some((x) => x.includes('COMPLIANCE') || x.includes('VISA'))) return 'compliance';
  if (r.some((x) => x.includes('FINANCE'))) return 'finance';
  if (r.some((x) => x.includes('OPERATOR'))) return 'operator';
  return null;
}

/**
 * Which dashboard is "home", from the server profile only. Platform and
 * travelers are decided by organization; others by the role codes `/auth/me`
 * returns, kept only when the account actually holds that dashboard's
 * capability, otherwise by the capabilities it holds. Nothing chosen on the
 * device can change it.
 */
export function dashboardFor(profile: Profile | null | undefined): DashboardType | null {
  if (!profile || !Array.isArray(profile.permissions)) return null;
  const kind = workspaceKind(profile);
  if (kind === 'platform') return 'admin';
  if (kind === 'traveler') return 'pilgrim';
  const has = (c: string) => profile.permissions.includes(c);
  const byRole = dashboardFromServerRoles(profile.roles ?? []);
  if (byRole && has(DASHBOARD_CAPABILITY[byRole])) return byRole;
  const order = ['operator', 'hotel', 'transport', 'compliance', 'finance'] as const;
  return order.find((d) => has(DASHBOARD_CAPABILITY[d])) ?? 'operator';
}

export const DASHBOARD_LABEL: Readonly<Record<DashboardType, string>> = {
  operator: 'Operator / Agency',
  hotel: 'Hotel',
  transport: 'Transport',
  compliance: 'Visa & Compliance',
  finance: 'Finance',
  admin: 'Platform administrator',
  pilgrim: 'Traveler',
};

/** Normalises the `/auth/me` payload; returns null when it is not a usable profile. */
export function parseProfile(raw: unknown): Profile | null {
  const p = raw as Record<string, any> | null;
  if (!p || typeof p !== 'object') return null;
  const id = typeof p.id === 'string' ? p.id : typeof p.sub === 'string' ? p.sub : null;
  if (!id || typeof p.tenantId !== 'string' || !Array.isArray(p.permissions)) return null;
  const t = p.tenant && typeof p.tenant === 'object' ? p.tenant : null;
  return {
    id,
    email: typeof p.email === 'string' ? p.email : null,
    firstName: typeof p.firstName === 'string' ? p.firstName : null,
    lastName: typeof p.lastName === 'string' ? p.lastName : null,
    roles: Array.isArray(p.roles) ? p.roles.filter((r: unknown) => typeof r === 'string') : [],
    permissions: p.permissions.filter((r: unknown) => typeof r === 'string'),
    tenantId: p.tenantId,
    tenantType: typeof p.tenantType === 'string' ? p.tenantType : '',
    tenantStatus: typeof p.tenantStatus === 'string' ? p.tenantStatus : '',
    tenant: t ? { id: String(t.id ?? ''), name: String(t.name ?? ''), slug: String(t.slug ?? ''), type: String(t.type ?? ''), status: String(t.status ?? '') } : null,
    emailVerified: !!p.emailVerified,
    hasPassword: !!p.hasPassword,
    termsRequired: p.termsRequired === true,
  };
}

export function displayName(profile: Profile | null | undefined): string {
  if (!profile) return '';
  const name = `${profile.firstName ?? ''} ${profile.lastName ?? ''}`.trim();
  return name || profile.email || 'Account';
}
