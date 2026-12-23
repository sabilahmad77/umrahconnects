import { RequestDetail } from '@/components/requests/request-detail';

export const metadata = { title: 'Marketplace Request' };

export default async function RequestDetailPage({ params }: { params: Promise<{ id: string }> }) {
  return <RequestDetail id={(await params).id} />;
}
