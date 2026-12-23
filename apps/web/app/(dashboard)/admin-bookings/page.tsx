import { AdminBookingsView } from '@/components/admin/admin-bookings-view';
export const metadata = { title: 'All Bookings' };

/** `?tenant=` opens the list for one organization (linked from its page). */
export default async function AdminBookingsPage({ searchParams }: { searchParams: Promise<{ tenant?: string }> }) {
  return <AdminBookingsView initialTenantId={(await searchParams).tenant} />;
}
