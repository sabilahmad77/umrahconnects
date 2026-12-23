import { AdminKycView } from '@/components/admin/admin-kyc-view';

export const metadata = { title: 'KYC Verification' };

/** `?tenant=<id>` narrows the review to one organization (linked from its detail page). */
export default async function AdminKycPage({ searchParams }: { searchParams: Promise<{ tenant?: string }> }) {
  const { tenant } = await searchParams;
  return <AdminKycView tenantId={typeof tenant === 'string' ? tenant : undefined} />;
}
