import { AdminUsersView } from '@/components/admin/admin-users-view';
export const metadata = { title: 'All Users' };

/** `?tenant=` opens the list for one organization (linked from its page). */
export default async function AdminUsersPage({ searchParams }: { searchParams: Promise<{ tenant?: string }> }) {
  return <AdminUsersView initialTenantId={(await searchParams).tenant} />;
}
