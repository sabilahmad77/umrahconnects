/** Contact details that the two sides of an accepted offer see on the request. */
export interface OfferContact { name?: string | null; phone?: string | null; email?: string | null }

/** Shown above Accept; the traveler must read it before their details go to the provider. */
export const acceptNotice = (request: { contactSharing?: boolean } | null | undefined, seller?: string | null): string | null =>
  request?.contactSharing === true
    ? `If you accept, ${seller?.trim() || 'this provider'} will see your name, phone number and email address, and you will see their business contact details.`
    : null;

/** Shown in the offer form. */
export const offerNotice = (request: { contactSharing?: boolean } | null | undefined): string | null =>
  request?.contactSharing === true ? 'If your offer is accepted, the traveler sees your business phone and email, and you see their name, phone and email.' : null;

/** The server shares nothing unless the app says that the notice was on the screen. */
export const acceptBody = (notice: string | null): { shareContact: true } | undefined => (notice ? { shareContact: true } : undefined);

export interface ContactView { title: string; name: string | null; phone: string | null; email: string | null; empty: string | null }

export function contactView(contact: OfferContact | null | undefined, isOwner: boolean): ContactView | null {
  if (!contact) return null;
  const [name, phone, email] = [contact.name, contact.phone, contact.email].map((v) => v?.trim() || null);
  return {
    title: isOwner ? 'Contact the provider' : 'Contact the traveler',
    name, phone, email,
    empty: phone || email ? null : isOwner ? 'This provider has not listed a business phone or email.' : 'This traveler has no phone or email on their account.',
  };
}

/** Opens the dialer: digits and a leading plus only. */
export const phoneLink = (phone: string) => `tel:${phone.replace(/(?!^\+)\D/g, '')}`;
