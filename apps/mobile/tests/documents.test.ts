import {  test } from 'node:test';
import assert from 'node:assert/strict';
import {
  classifyLinkStatus, documentActions, documentFileProblem, documentMatches, DOCUMENT_MAX_BYTES, documentUploadPart, isIsoDate, isTransientFailure,
  travelerDocumentKind, travelerUploadLanded, uploadLanded, uploadPercent, imageFileProblem
} from '../lib/pure/documents.ts';

test('accepts what the server accepts, by extension or declared type', () => {
  for (const name of ['a.pdf', 'A.PDF', 'b.jpg', 'c.jpeg', 'd.png', 'e.webp', 'f.heic', 'g.tif', 'h.tiff']) {
    assert.equal(documentFileProblem({ name, size: 1000 }), null, name);
  }
  // Android content providers may hand back a name without an extension.
  assert.equal(documentFileProblem({ name: 'scan', size: 1000, mimeType: 'application/pdf' }), null);
});

test('refuses other types before uploading (gif is public-media only)', () => {
  for (const name of ['a.gif', 'a.exe', 'a.html', 'a.svg', 'a.docx', 'noextension']) {
    assert.match(documentFileProblem({ name, size: 1000 }) ?? '', /PDF or an image/, name);
  }
});

test('the 15 MB limit and the 12 byte floor match the server; an unknown size is left to the server', () => {
  assert.equal(documentFileProblem({ name: 'a.pdf', size: DOCUMENT_MAX_BYTES }), null);
  assert.match(documentFileProblem({ name: 'a.pdf', size: DOCUMENT_MAX_BYTES + 1 }) ?? '', /larger than 15 MB/);
  assert.match(documentFileProblem({ name: 'a.pdf', size: 11 }) ?? '', /too small/);
  assert.equal(documentFileProblem({ name: 'a.pdf', size: 12 }), null);
  assert.equal(documentFileProblem({ name: 'a.pdf' }), null);
});

test('the multipart part always has a type', () => {
  assert.deepEqual(documentUploadPart({ uri: 'file:///x', name: 'a.PDF' }), { uri: 'file:///x', name: 'a.PDF', type: 'application/pdf' });
  assert.equal(documentUploadPart({ uri: 'u', name: 'scan', mimeType: 'image/png' }).type, 'image/png');
  assert.equal(documentUploadPart({ uri: 'u', name: 'scan', mimeType: 'application/x-weird' }).type, 'application/octet-stream');
});

test('progress never reads 100 before the server has answered', () => {
  assert.equal(uploadPercent(0, 100), 0);
  assert.equal(uploadPercent(50, 100), 50);
  assert.equal(uploadPercent(100, 100), 99);
  assert.equal(uploadPercent(50, undefined), null);
  assert.equal(uploadPercent(50, 0), null);
});

test('a dropped connection counts as stored only when the server shows a newer version', () => {
  assert.equal(uploadLanded(1, { version: 2 }), true);
  assert.equal(uploadLanded(1, { version: 1 }), false);
  assert.equal(uploadLanded(0, undefined), false);
  assert.equal(uploadLanded(0, {}), false);
});

test('only a transient failure offers a retry', () => {
  for (const kind of ['network', 'server', 'unavailable', 'unknown']) assert.equal(isTransientFailure(kind), true, kind);
  for (const kind of ['validation', 'forbidden', 'notFound', 'unauthorized']) assert.equal(isTransientFailure(kind), false, kind);
});

const received = { status: 'RECEIVED', url: 'private:x' };
const none = { canSubmit: false, canManage: false };
const submit = { canSubmit: true, canManage: false };
const both = { canSubmit: true, canManage: true };

test('a read-only account can only open', () => {
  assert.deepEqual(documentActions(received, none), { open: true, upload: false, verify: false, reject: false, remove: false });
});

test('decisions need the manage capability and a file to verify', () => {
  assert.equal(documentActions(received, submit).verify, false);
  assert.equal(documentActions(received, both).verify, true);
  assert.equal(documentActions({ status: 'MISSING', url: null }, both).verify, false);
  assert.equal(documentActions({ status: 'MISSING', url: null }, both).open, false);
  assert.equal(documentActions({ status: 'VERIFIED', url: 'x' }, both).verify, false);
  assert.equal(documentActions({ status: 'RECEIVED', effectiveStatus: 'EXPIRED', isExpired: true, url: 'x' }, both).verify, false);
  assert.equal(documentActions({ status: 'REJECTED', url: 'x' }, both).reject, false);
});

test('removing a verified document needs the manage capability', () => {
  assert.equal(documentActions({ status: 'VERIFIED', url: 'x' }, submit).remove, false);
  assert.equal(documentActions({ status: 'VERIFIED', url: 'x' }, both).remove, true);
  assert.equal(documentActions(received, submit).remove, true);
});

test('a cancelled application is closed: files open, nothing changes', () => {
  assert.deepEqual(documentActions(received, both, 'CANCELLED'), { open: true, upload: false, verify: false, reject: false, remove: false });
});

test('link statuses', () => {
  assert.equal(classifyLinkStatus(200), 'ok');
  assert.equal(classifyLinkStatus(206), 'ok');
  assert.equal(classifyLinkStatus(401), 'expired');
  assert.equal(classifyLinkStatus(403), 'expired');
  assert.equal(classifyLinkStatus(404), 'missing');
  assert.equal(classifyLinkStatus(500), 'failed');
});

test('dates are real calendar dates', () => {
  assert.equal(isIsoDate('2031-05-20'), true);
  for (const bad of ['2031-02-30', '20-05-2031', '2031-5-2', '', 'tomorrow']) assert.equal(isIsoDate(bad), false, bad);
});

test('the register search covers the applicant', () => {
  const doc = { name: 'Passport bio page', type: 'PASSPORT', application: { applicantName: 'Abubakar Suleiman', applicationNumber: 'VISA-1' } };
  assert.equal(documentMatches(doc, ''), true);
  assert.equal(documentMatches(doc, 'bio'), true);
  assert.equal(documentMatches(doc, 'suleiman'), true);
  assert.equal(documentMatches(doc, 'visa-1'), true);
  assert.equal(documentMatches(doc, 'hotel'), false);
});

test('listing photos: images up to 5 MB, checked before uploading', () => {
  assert.equal(imageFileProblem({ name: 'a.JPG', size: 10 }), null);
  assert.equal(imageFileProblem({ name: 'photo', mimeType: 'image/png' }), null);
  assert.match(imageFileProblem({ name: 'a.pdf', mimeType: 'application/pdf' }) ?? '', /JPEG/);
  assert.match(imageFileProblem({ name: 'a.heic', mimeType: 'image/heic' }) ?? '', /JPEG/);
  assert.match(imageFileProblem({ name: 'a.png', size: 5 * 1024 * 1024 + 1 }) ?? '', /5 MB/);
});

test('a traveler document without the marker is an older web link', () => {
  assert.equal(travelerDocumentKind({ linked: false, fileUrl: null }), 'file');
  assert.equal(travelerDocumentKind({ linked: true, fileUrl: 'https://example.com/a.pdf' }), 'link');
  assert.equal(travelerDocumentKind({ fileUrl: 'https://example.com/a.pdf' }), 'link');
});

test('a lost answer is checked against the traveler record before the upload is offered again', () => {
  const old = { id: 'a', type: 'PASSPORT', fileName: 'old.pdf' };
  const fresh = { id: 'b', type: 'PASSPORT', fileName: 'new.pdf' };
  const sent = { name: 'new.pdf', type: 'PASSPORT' };
  assert.equal(travelerUploadLanded([old], [old, fresh], sent), true);
  assert.equal(travelerUploadLanded([old], [old], sent), false);
  assert.equal(travelerUploadLanded([old, fresh], [old, fresh], sent), false, 'the same name was already there');
  assert.equal(travelerUploadLanded([old], [old, { ...fresh, fileName: 'someone-else.pdf' }], sent), false);
  assert.equal(travelerUploadLanded([old], [fresh], { ...sent, replacesId: 'a' }), true);
  assert.equal(travelerUploadLanded([old], [old, fresh], { ...sent, replacesId: 'a' }), false, 'the old one is still there');
  assert.equal(travelerUploadLanded([old], [], { ...sent, replacesId: 'a' }), false, 'someone removed it');
  assert.equal(travelerUploadLanded([old], undefined, sent), false);
});
