'use client';

import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { apiClient } from '@/lib/api';

/** Invoices organizations issued to the signed-in traveler (/travelers/me/invoices). Read only. */

export interface TravelerInvoiceSummary {
  id: string;
  invoiceRef: string;
  status: string;
  isOverdue: boolean;
  currency: string;
  issuedAt: string | null;
  dueAt: string | null;
  totalCents: number;
  paidCents: number;
  dueCents: number;
  organization: { name: string };
  traveler: { name: string };
}

export interface TravelerInvoice extends TravelerInvoiceSummary {
  issuedToName: string | null;
  paidAt: string | null;
  subtotalCents: number;
  taxCents: number;
  discountCents: number;
  lineItems: { description: string; quantity: number | null; unitPriceCents: number | null; totalCents: number | null }[];
  bookingRef: string | null;
  issuer: { name: string; nameAr: string | null; licenseNumber: string | null; email: string | null; phone: string | null; website: string | null };
}

interface InvoicePage { items: TravelerInvoiceSummary[]; total: number; page: number; totalPages: number }

export function useMyInvoices() {
  return useInfiniteQuery({
    queryKey: ['travelers', 'me', 'invoices'],
    initialPageParam: 1,
    queryFn: async ({ pageParam }) =>
      (await apiClient.get('/travelers/me/invoices', { params: { page: pageParam, limit: 10 } })).data.data as InvoicePage,
    getNextPageParam: (last) => (last.page < last.totalPages ? last.page + 1 : undefined),
  });
}

export function useMyInvoice(id: string) {
  return useQuery({
    queryKey: ['travelers', 'me', 'invoices', 'detail', id],
    queryFn: async () => (await apiClient.get(`/travelers/me/invoices/${id}`)).data.data as TravelerInvoice,
  });
}
