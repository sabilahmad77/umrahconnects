import { PilgrimDetail } from '@/components/pilgrims/pilgrim-detail';
export const metadata = { title: 'Pilgrim' };
export default async function PilgrimDetailPage({ params }: { params: Promise<{ id: string }> }) {
  return <PilgrimDetail id={(await params).id} />;
}
