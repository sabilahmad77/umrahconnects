import { DriverDetail } from '@/components/transport/driver-detail';
export const metadata = { title: 'Driver' };
export default async function DriverDetailPage({ params }: { params: Promise<{ id: string }> }) {
  return <DriverDetail id={(await params).id} />;
}
