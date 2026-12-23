import { PilgrimList } from '@/components/pilgrims/pilgrim-list';
import { expiringOnly, type ExpiringSearch } from '@/components/ui/expiring-notice';

export const metadata = { title: 'Pilgrims & CRM' };

export default async function PilgrimsPage(props: ExpiringSearch) {
  const expiring = await expiringOnly(props);
  // The key starts the list afresh, from its first page and without a filter.
  return <PilgrimList key={String(expiring)} expiring={expiring} />;
}
