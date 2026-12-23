import { test } from 'node:test';
import assert from 'node:assert/strict';
import { acceptBody, acceptNotice, contactView, offerNotice, phoneLink } from '../lib/pure/contact.ts';

test('details are only shared when the notice was on the screen', () => {
  const notice = acceptNotice({ contactSharing: true }, 'Al Noor Hotels');
  assert.match(notice!, /Al Noor Hotels will see your name, phone number and email address/);
  assert.match(acceptNotice({ contactSharing: true }, ' ')!, /this provider will see/);
  assert.deepEqual(acceptBody(notice), { shareContact: true });
  // Switched off, or a server that does not know the feature: no notice, and nothing is sent.
  for (const request of [{ contactSharing: false }, {}, null, undefined]) {
    assert.equal(acceptNotice(request, 'Al Noor Hotels'), null);
    assert.equal(offerNotice(request), null);
    assert.equal(acceptBody(acceptNotice(request, 'Al Noor Hotels')), undefined);
  }
});

test('nothing is drawn when the server gives no contact', () => {
  assert.equal(contactView(undefined, true), null);
  assert.equal(contactView(null, false), null);
});

test('each side sees who to contact, and missing details are said', () => {
  assert.deepEqual(contactView({ name: 'Al Noor', phone: ' +966 1 ', email: null }, true), { title: 'Contact the provider', name: 'Al Noor', phone: '+966 1', email: null, empty: null });
  assert.equal(contactView({ name: 'Al Noor', phone: '', email: null }, true)!.empty, 'This provider has not listed a business phone or email.');
  assert.equal(contactView({ name: 'Sara', phone: null, email: 's@x.test' }, false)!.title, 'Contact the traveler');
});

test('a phone number opens the dialer without spaces or marks', () => {
  assert.equal(phoneLink('+966 (55) 123-4567'), 'tel:+966551234567');
  assert.equal(phoneLink('055 123'), 'tel:055123');
});
