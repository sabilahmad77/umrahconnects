import React from 'react';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { AcceptNotice, ContactCard, OfferNotice, sharesContact } from '../components/requests/offer-contact';

const offer = { seller: { name: 'Al Noor Hotels' } };
const source = (path: string) => readFileSync(join(__dirname, '..', path), 'utf8');

describe('contact details after an accepted offer', () => {
  it('tells the traveler before accepting, and the provider before offering', () => {
    const html = renderToStaticMarkup(<AcceptNotice request={{ contactSharing: true }} offer={offer} />);
    expect(html).toContain('Al Noor Hotels will see your name, phone number and email address');
    expect(renderToStaticMarkup(<OfferNotice request={{ contactSharing: true }} />)).toContain('the traveler sees your business phone and email');
  });

  it('shows no notice, and sends no consent, when sharing is off or the server does not know it', () => {
    for (const request of [{ contactSharing: false }, {}, null, undefined]) {
      expect(renderToStaticMarkup(<><AcceptNotice request={request} offer={offer} /><OfferNotice request={request} /></>)).toBe('');
      expect(sharesContact(request)).toBe(false);
    }
  });

  it('every place that accepts an offer shows the notice with the consent it sends', () => {
    for (const path of ['components/requests/request-detail.tsx', 'components/requests/requests-view.tsx', 'components/my-offers/my-offers-view.tsx']) {
      const text = source(path);
      expect(text.match(/accept\.mutateAsync\(/g)).toHaveLength(1);
      expect(text).toMatch(/accept\.mutateAsync\(\{[^}]*shareContact: sharesContact\(/);
      expect(text).toContain('<AcceptNotice ');
    }
  });

  it('draws nothing without a contact, and links to the phone and email it gets', () => {
    expect(renderToStaticMarkup(<ContactCard contact={undefined} isOwner />)).toBe('');
    const html = renderToStaticMarkup(<ContactCard contact={{ name: 'Al Noor Hotels', phone: '+966 11 222', email: 'desk@example.test' }} isOwner />);
    for (const text of ['Contact the provider', 'href="tel:+96611222"', 'href="mailto:desk@example.test"']) expect(html).toContain(text);
    expect(renderToStaticMarkup(<ContactCard contact={{ name: 'Al Noor', phone: null, email: null }} isOwner />)).toContain('has not listed a business phone or email');
  });

  it('the privacy page says so', () => {
    expect(source('app/privacy/page.tsx')).toContain('Contact details after you accept an offer');
  });
});
