import { VehicleDetail } from '@/components/transport/vehicle-detail';
export const metadata = { title: 'Vehicle' };
export default async function VehicleDetailPage({ params }: { params: Promise<{ id: string }> }) {
  return <VehicleDetail id={(await params).id} />;
}
