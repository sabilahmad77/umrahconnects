import { HotelDetail } from '@/components/hotels/hotel-detail';
export const metadata = { title: 'Hotel' };
export default async function HotelDetailPage({ params }: { params: Promise<{ id: string }> }) {
  return <HotelDetail id={(await params).id} />;
}
