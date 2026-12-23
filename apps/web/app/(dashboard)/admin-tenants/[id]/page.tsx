import { AdminTenantDetail } from '@/components/admin/admin-tenant-detail';

export const metadata = { title: 'Tenant' };

export default async function AdminTenantDetailPage({ params }: { params: Promise<{ id: string }> }) {
  return <AdminTenantDetail id={(await params).id} />;
}
