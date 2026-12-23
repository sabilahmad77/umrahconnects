import { ListingDetail } from '@/components/marketplace/listing-detail';

export const metadata = { title: 'Marketplace listing' };

export default async function ListingDetailPage({ params }: { params: Promise<{ id: string }> }) {
  return <ListingDetail id={(await params).id} />;
}
