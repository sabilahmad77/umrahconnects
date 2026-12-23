/**
 * The hours in which the API is already new and the website is still old. The old sign-up form does
 * not ask for the terms, so without this nobody could join until the new website is live.
 *
 * TERMS_SWITCHOVER_UNTIL names the moment it ends. Until then a sign-up that says nothing about the
 * terms creates the account and marks it; the new website and app ask that person before anything
 * else (`termsRequired` in GET /auth/me). An answer of "no" is still refused, and once the moment has
 * passed every new account must accept first, without a restart.
 */

/** `users.terms_version` of an account that still has to accept. Accounts from before the terms have null. */
export const TERMS_PENDING = 'PENDING';

export const MAX_SWITCHOVER_HOURS = 72;

const SETTING = 'TERMS_SWITCHOVER_UNTIL';
/** A zone is required: "18:00" alone would end at a different hour than the person meant. */
const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/;

function parse(value: string | undefined): Date | null | undefined {
  const text = value?.trim();
  if (!text) return undefined;
  const at = INSTANT.test(text) ? new Date(text) : null;
  return at && !Number.isNaN(at.getTime()) ? at : null;
}

/** When the switch-over ends, or null when it is not set, has ended, or is not a usable setting. */
export function switchoverEndsAt(value: string | undefined, now = Date.now()): Date | null {
  const at = parse(value);
  if (!at || at.getTime() <= now || at.getTime() - now > MAX_SWITCHOVER_HOURS * 3_600_000) return null;
  return at;
}

/** Why the API must not start with this value, if there is a reason. */
export function switchoverProblem(value: string | undefined, now = Date.now()): string | null {
  const at = parse(value);
  if (at === undefined) return null;
  if (at === null) return `${SETTING} must be a date and time with a zone, such as 2027-01-15T18:00:00+03:00`;
  if (at.getTime() - now > MAX_SWITCHOVER_HOURS * 3_600_000)
    return `${SETTING} must be at most ${MAX_SWITCHOVER_HOURS} hours ahead`;
  return null;
}
