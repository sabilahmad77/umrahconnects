import { VisaDetail } from '@/components/compliance/visa-detail';

export const metadata = { title: 'Visa Application' };

export default async function VisaDetailPage({ params }: { params: Promise<{ id: string }> }) {
  return <VisaDetail id={(await params).id} />;
}
