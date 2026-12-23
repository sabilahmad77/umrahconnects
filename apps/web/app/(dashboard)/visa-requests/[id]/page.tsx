import { VisaRequestDetail } from '@/components/compliance/visa-request-detail';

export const metadata = { title: 'Visa Service Request' };

export default async function VisaRequestDetailPage({ params }: { params: Promise<{ id: string }> }) {
  return <VisaRequestDetail id={(await params).id} />;
}
