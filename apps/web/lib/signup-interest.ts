/**
 * What a new account said it is at sign-up. The account itself always starts as
 * a traveler; a company then registers its organization, which needs a confirmed
 * email. That happens in the email's own tab or on another day, so the choice is
 * kept in this browser for that account until the organization exists.
 * It decides which page is offered next, never what the account may do.
 */
import type { OrganizationType } from '@/components/onboarding/organization-rules';

const KEY = 'uc.signupInterest';

const TYPE_FOR_ROLE: Readonly<Record<string, OrganizationType>> = {
  operator: 'OPERATOR',
  hotel: 'VENDOR_HOTEL',
  transport: 'VENDOR_TRANSPORT',
  compliance: 'VENDOR_VISA',
};
const TYPES: readonly string[] = [...Object.values(TYPE_FOR_ROLE), 'MU_ASSASA'];

/** The organization type a sign-up choice leads to; undefined for travelers and finance staff. */
export const organizationTypeFor = (role: string): OrganizationType | undefined =>
  TYPE_FOR_ROLE[role];

/** Where a company goes right after signing up. */
export const registerOrganizationPath = (type: OrganizationType) => `/onboarding?type=${type}`;

/** A `?type=` value from the address, if it is a type the form offers. */
export const organizationTypeFromSearch = (search: string): OrganizationType | null => {
  const type = new URLSearchParams(search).get('type');
  return type && TYPES.includes(type) ? (type as OrganizationType) : null;
};

export function rememberSignupInterest(userId: string, type: OrganizationType): void {
  try {
    localStorage.setItem(KEY, JSON.stringify({ userId, type }));
  } catch {
    // Storage is off: the menu still offers "Register organization".
  }
}

export function signupInterest(userId: string | undefined): OrganizationType | null {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? 'null');
    return saved && userId && saved.userId === userId && TYPES.includes(saved.type) ? saved.type : null;
  } catch {
    return null;
  }
}

export function forgetSignupInterest(): void {
  try {
    localStorage.removeItem(KEY);
  } catch {
    // Nothing was stored.
  }
}
