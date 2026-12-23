/**
 * After an offer is accepted, the requester and that provider see how to reach each other.
 * "false" turns it off at once, also for offers accepted before.
 */
export const CONTACT_SHARING_SETTING = 'OFFER_CONTACT_SHARING';

type Env = (name: string) => string | undefined;

/** Only empty or "true" is on: a mistyped "off" must not leave it on. */
export const contactSharingOn = (env: Env) => ['', 'true'].includes(env(CONTACT_SHARING_SETTING)?.trim() ?? '');

export const contactSharingProblem = (env: Env): string | null =>
  ['', 'true', 'false'].includes(env(CONTACT_SHARING_SETTING)?.trim() ?? '') ? null : `${CONTACT_SHARING_SETTING} must be true or false`;
