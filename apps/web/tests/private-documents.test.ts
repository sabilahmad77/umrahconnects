import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const get = vi.fn();
vi.mock('../lib/api', () => ({ apiClient: { get: (...args: unknown[]) => get(...args) } }));

const typed = vi.hoisted(() => ({ now: false }));
vi.mock('../lib/unsaved', () => ({ hasTypedText: () => typed.now }));

import { documentFileProblem, openKycDocument, openTravelerDocument, openVisaDocument } from '../lib/private-documents';

describe('opening a private document', () => {
  let fetched: { href: string; download?: string }[];
  const open = vi.fn();

  beforeEach(() => {
    fetched = [];
    typed.now = false;
    vi.stubGlobal('window', { open, location: { href: 'https://site.test/pilgrims/1', origin: 'https://site.test' } });
    vi.stubGlobal('document', {
      createElement: () => {
        const link: any = { click: () => fetched.push({ href: link.href, download: link.download }), remove: vi.fn() };
        return link;
      },
      body: { appendChild: vi.fn() },
    });
    get.mockReset();
    open.mockReset();
  });
  afterEach(() => vi.unstubAllGlobals());

  it('saves the file from the current page, without leaving a tab behind', async () => {
    get.mockResolvedValue({ data: { data: { url: '/proxy-api/documents/signed/abc' } } });
    await openVisaDocument('doc-1', 3);
    expect(get).toHaveBeenCalledWith('/documents/visa/doc-1/url?version=3');
    // The attribute is what keeps the page in place when the file can no longer be sent.
    expect(fetched).toEqual([{ href: '/proxy-api/documents/signed/abc', download: '' }]);
    expect(open).not.toHaveBeenCalled();
  });

  it('does not leave a half-filled form for a file at another address', async () => {
    const url = 'https://storage.test/passport?signature=1';
    get.mockResolvedValue({ data: { data: { url } } });
    const tab: { opener: unknown } = { opener: 'this page' };
    open.mockReturnValue(tab);
    typed.now = true;
    await openTravelerDocument('doc-6');
    expect(open).toHaveBeenCalledWith(url, '_blank');
    expect(tab.opener).toBeNull();
    expect(fetched).toEqual([]);

    // No new tab allowed: the file is still fetched, and the browser asks before leaving.
    open.mockReturnValue(null);
    await openTravelerDocument('doc-6');
    expect(fetched).toEqual([{ href: url, download: '' }]);

    // Nothing typed: no tab is left behind.
    open.mockClear();
    typed.now = false;
    await openTravelerDocument('doc-6');
    expect(open).not.toHaveBeenCalled();
  });

  it('reports the server message when the link is refused, and fetches nothing', async () => {
    get.mockRejectedValue({ response: { status: 404, data: { error: { message: 'Document not found' } } } });
    const onError = vi.fn();
    await openVisaDocument('doc-3', undefined, onError);
    expect(onError).toHaveBeenCalledWith('Document not found');
    expect(fetched).toEqual([]);
  });

  it('mints a fresh link on every click instead of reusing an old (possibly expired) one', async () => {
    get.mockResolvedValueOnce({ data: { data: { url: '/proxy-api/documents/signed/first' } } });
    get.mockResolvedValueOnce({ data: { data: { url: '/proxy-api/documents/signed/second' } } });
    await openVisaDocument('doc-4');
    await openVisaDocument('doc-4');
    expect(fetched.map((f) => f.href)).toEqual(['/proxy-api/documents/signed/first', '/proxy-api/documents/signed/second']);
  });

  it('asks each kind of document at its own endpoint', async () => {
    get.mockResolvedValue({ data: { data: { url: '/proxy-api/documents/signed/t' } } });
    await openTravelerDocument('doc-5');
    await openKycDocument('kyc-1', 2);
    expect(get.mock.calls.map(([path]) => path)).toEqual(['/documents/traveler/doc-5/url', '/documents/kyc/kyc-1/2/url']);
  });

  it('names the reason a chosen file would be refused', () => {
    expect(documentFileProblem({ name: 'passport.PDF', size: 15 * 1024 * 1024 })).toBeNull();
    expect(documentFileProblem({ name: 'passport.pdf', size: 15 * 1024 * 1024 + 1 })).toMatch(/larger than 15 MB/);
    expect(documentFileProblem({ name: 'page.html', size: 10 })).toMatch(/PDF or an image/);
  });
});
