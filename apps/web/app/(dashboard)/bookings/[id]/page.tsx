import { BookingDetail } from '@/components/bookings/booking-detail';
export const metadata = { title: 'Booking' };
export default async function BookingDetailPage({ params }: { params: Promise<{ id: string }> }) {
  return <BookingDetail id={(await params).id} />;
}
