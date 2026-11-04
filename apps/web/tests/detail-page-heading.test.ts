/**
 * A detail page whose record is missing, belongs to another organization or
 * failed to load still needs a page heading. Checked in the source of each page's
 * own component: a bare `return <QueryFailure` there is an alert with no heading.
 * (Sections further down a page have their own components and may use it freely.)
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const DETAILS: [string, string][] = [
  ['components/admin/admin-tenant-detail.tsx', 'AdminTenantDetail'],
  ['components/bookings/booking-detail.tsx', 'BookingDetail'],
  ['components/compliance/visa-detail.tsx', 'VisaDetail'],
  ['components/compliance/visa-request-detail.tsx', 'VisaRequestDetail'],
  ['components/finance/invoice-detail.tsx', 'InvoiceDetail'],
  ['components/groups/community-group-detail.tsx', 'CommunityGroupDetail'],
  ['components/groups/group-detail.tsx', 'GroupDetail'],
  ['components/hotels/hotel-detail.tsx', 'HotelDetail'],
  ['components/marketplace/listing-detail.tsx', 'ListingDetail'],
  ['components/pilgrims/pilgrim-detail.tsx', 'PilgrimDetail'],
  ['components/requests/request-detail.tsx', 'RequestDetail'],
  ['components/transport/driver-detail.tsx', 'DriverDetail'],
  ['components/transport/route-detail.tsx', 'RouteDetail'],
  ['components/transport/vehicle-detail.tsx', 'VehicleDetail'],
];

describe('detail pages keep a heading when the record cannot be shown', () => {
  it.each(DETAILS)('%s', (file, name) => {
    const source = readFileSync(join(__dirname, '..', file), 'utf8');
    const start = source.indexOf(`export function ${name}`);
    expect(start, `${name} not found in ${file}`).toBeGreaterThanOrEqual(0);
    const rest = source.slice(start + 1);
    const end = rest.search(/\n(export )?(async )?function /);
    const body = end < 0 ? rest : rest.slice(0, end);
    expect(body).not.toMatch(/return <QueryFailure/);
    expect(body).toMatch(/UnavailablePage|<h1/);
  });
});
