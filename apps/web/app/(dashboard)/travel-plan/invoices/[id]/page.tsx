import { MyInvoiceDetail } from '@/components/travelers/my-invoice-detail';

export const metadata = { title: 'My invoice' };

export default async function MyInvoicePage({ params }: { params: Promise<{ id: string }> }) {
  return <MyInvoiceDetail id={(await params).id} />;
}
