import { RouteDetail } from '@/components/transport/route-detail';
export const metadata = { title: 'Route' };
export default async function RouteDetailPage({ params }: { params: Promise<{ id: string }> }) {
  return <RouteDetail id={(await params).id} />;
}
