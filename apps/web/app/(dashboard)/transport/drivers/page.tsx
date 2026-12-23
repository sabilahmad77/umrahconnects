import { TransportTabs } from '@/components/transport/transport-tabs';
import { expiringOnly, type ExpiringSearch } from '@/components/ui/expiring-notice';
export const metadata = { title: 'Drivers' };
export default async function DriversPage(props: ExpiringSearch) {
  const expiring = await expiringOnly(props);
  return <TransportTabs key={String(expiring)} fixedSection="drivers" expiring={expiring} />;
}
