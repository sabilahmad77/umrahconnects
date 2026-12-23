import { ComplianceList } from '@/components/compliance/compliance-list';
import { expiringOnly, type ExpiringSearch } from '@/components/ui/expiring-notice';
export const metadata = { title: 'Visa & Compliance' };
export default async function CompliancePage(props: ExpiringSearch) {
  const expiring = await expiringOnly(props);
  return <ComplianceList key={String(expiring)} expiring={expiring} />;
}
