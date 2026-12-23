import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const asked = vi.hoisted(() => ({ lists: [] as any[], items: [] as any[], invoiceStatus: 404 }));
const list = vi.hoisted(() => (params: any) => {
  asked.lists.push(params);
  return { data: { items: asked.items, total: asked.items.length }, isLoading: false, error: null, refetch: () => undefined };
});
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: () => undefined }), usePathname: () => '/pilgrims' }));
vi.mock('@tanstack/react-query', async (actual) => ({
  ...(await actual<any>()),
  useQuery: () => ({ data: undefined, isLoading: false, error: null, refetch: () => undefined }),
  useMutation: () => ({ mutateAsync: async () => undefined, isPending: false }),
  useQueryClient: () => ({}),
}));
vi.mock('@/hooks/use-capabilities', () => ({ useCapabilities: () => ({ ready: true, can: () => true }) }));
vi.mock('@/hooks/use-api', async (actual) => ({ ...(await actual<any>()), usePilgrims: list }));
vi.mock('@/hooks/use-visa', async (actual) => ({ ...(await actual<any>()), useVisaList: list }));
vi.mock('@/hooks/use-transport', async (actual) => ({ ...(await actual<any>()), useDriverList: list }));
vi.mock('@/hooks/use-traveler-invoices', () => ({
  useMyInvoice: () => ({ data: undefined, isLoading: false, error: { response: { status: asked.invoiceStatus } }, refetch: () => undefined }),
}));

import PilgrimsPage from '@/app/(dashboard)/pilgrims/page';
import CompliancePage from '@/app/(dashboard)/compliance/page';
import DriversPage from '@/app/(dashboard)/transport/drivers/page';
import { MyInvoiceDetail } from '@/components/travelers/my-invoice-detail';

const open = async (Page: (props: any) => Promise<any>, search: object) =>
  renderToStaticMarkup(await Page({ searchParams: Promise.resolve(search) }));

/** A reminder about several records opens one of these lists with `?expiring=1`. */
describe.each([
  ['/pilgrims', PilgrimsPage, { id: 'a', firstNameEn: 'Amina', status: 'BOOKED', passportExpiry: '2027-03-04T00:00:00.000Z' }, 'Passport expires', 'No passport expires soon'],
  ['/compliance', CompliancePage, { id: 'a', applicantName: 'Amina', status: 'APPROVED', expiresAt: '2027-03-04T00:00:00.000Z' }, 'Expires', 'No visa expires soon'],
  ['/transport/drivers', DriversPage, { id: 'a', firstName: 'Amina', status: 'AVAILABLE', licenseExpiry: '2027-03-04T00:00:00.000Z' }, 'Licence', 'No driver’s licence expires soon'],
] as const)('%s opened from a reminder', (path, Page, record, label, none) => {
  beforeEach(() => { asked.lists = []; asked.items = [record]; });

  it('asks the server for the expiring records, shows the date and leads back to the whole list', async () => {
    const html = await open(Page, { expiring: '1' });
    expect(asked.lists.at(-1).expiring).toBe(true);
    expect(html).toContain('the earliest first');
    expect(html).toMatch(new RegExp(`href="${path}"[^>]*>Show all<`));
    expect(html).toMatch(new RegExp(`${label}[^<]*2027`));
  });

  it('says so when nothing expires any more', async () => {
    asked.items = [];
    expect(await open(Page, { expiring: '1' })).toContain(none);
  });

  it('is the whole list without it', async () => {
    const html = await open(Page, {});
    expect(asked.lists.at(-1).expiring).toBeUndefined();
    expect(html).not.toContain('Show all');
  });
});

describe('an invoice that is no longer available', () => {
  it('says why, and offers another try only when that can help', () => {
    asked.invoiceStatus = 404;
    const gone = renderToStaticMarkup(<MyInvoiceDetail id="x" />);
    expect(gone).toContain('It may have been cancelled or changed');
    expect(gone).not.toContain('Try again');
    asked.invoiceStatus = 500;
    expect(renderToStaticMarkup(<MyInvoiceDetail id="x" />)).toContain('Try again');
  });
});
