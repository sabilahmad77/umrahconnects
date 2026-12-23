import { InvoiceDetail } from '@/components/finance/invoice-detail';

export const metadata = { title: 'Invoice' };

export default async function InvoiceDetailPage({ params }: { params: Promise<{ id: string }> }) {
  return <InvoiceDetail id={(await params).id} />;
}
