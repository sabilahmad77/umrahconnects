import { Mail, Phone } from 'lucide-react';

/** True when accepting an offer on this request shares contact details (the server can switch it off). */
export const sharesContact = (request: any): boolean => request?.contactSharing === true;

/** Shown above every Accept button. Accepting without it on the screen shares nothing. */
export function AcceptNotice({ request, offer }: { request: any; offer: any }) {
  if (!sharesContact(request)) return null;
  return (
    <p className="text-xs text-gray-600">
      If you accept, {offer?.seller?.name || 'this provider'} will see your name, phone number and email address, and you will see their business contact details.
    </p>
  );
}

/** Shown in the offer form, before a provider sends its offer. */
export function OfferNotice({ request }: { request: any }) {
  if (!sharesContact(request)) return null;
  return <p className="text-xs text-gray-600">If your offer is accepted, the traveler sees your business phone and email, and you see their name, phone and email.</p>;
}

/** How to reach the other side of the accepted offer; the server sends it only to those two. */
export function ContactCard({ contact, isOwner }: { contact?: { name?: string | null; phone?: string | null; email?: string | null } | null; isOwner: boolean }) {
  if (!contact) return null;
  return (
    <section aria-labelledby="offer-contact" className="space-y-2 rounded-xl border border-gray-200 bg-white p-4">
      <h2 id="offer-contact" className="text-sm font-bold text-gray-900">{isOwner ? 'Contact the provider' : 'Contact the traveler'}</h2>
      {contact.name && <p dir="auto" className="text-sm text-gray-900">{contact.name}</p>}
      <div className="flex flex-wrap gap-x-5 gap-y-2 text-sm">
        {contact.phone && (
          <a href={`tel:${contact.phone.replace(/(?!^\+)\D/g, '')}`} className="inline-flex items-center gap-1.5 font-semibold text-brand-700 underline">
            <Phone className="h-4 w-4" aria-hidden="true" /> <span dir="ltr">{contact.phone}</span>
          </a>
        )}
        {contact.email && (
          <a href={`mailto:${contact.email}`} className="inline-flex items-center gap-1.5 break-all font-semibold text-brand-700 underline">
            <Mail className="h-4 w-4 shrink-0" aria-hidden="true" /> {contact.email}
          </a>
        )}
      </div>
      {!contact.phone && !contact.email && (
        <p className="text-sm text-gray-600">{isOwner ? 'This provider has not listed a business phone or email.' : 'This traveler has no phone or email on their account.'}</p>
      )}
    </section>
  );
}
