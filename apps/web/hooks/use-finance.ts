'use client';

import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { apiClient } from '@/lib/api';
import { isIdempotentReplay } from '@/lib/idempotency-key';

// ── Invoice detail ──
export function useInvoice(id?: string) {
  return useQuery({
    queryKey: ['finance', 'invoices', id],
    queryFn: async () => {
      const { data } = await apiClient.get(`/finance/invoices/${id}`);
      return data.data as any;
    },
    enabled: !!id,
  });
}

// ── Update invoice fields (customer, dates, notes; amounts while DRAFT) ──
export interface InvoiceTraveler {
  traveler: { id: string; name: string } | null;
  /** Chosen by the organization, or simply the booking's only traveler. */
  chosen: boolean;
  linked: boolean;
  visible: boolean;
  choices: { id: string; name: string }[];
}

/** Which traveler sees the invoice in their own account (finance:invoice:read with booking:booking:read). */
export function useInvoiceTraveler(id: string) {
  return useQuery({
    queryKey: ['finance', 'invoices', id, 'traveler'],
    queryFn: async () => (await apiClient.get(`/finance/invoices/${id}/traveler`)).data.data as InvoiceTraveler,
  });
}

export function useUpdateInvoice() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ id, ...body }: { id: string } & Record<string, any>) => {
      const { data } = await apiClient.put(`/finance/invoices/${id}`, body);
      return data.data;
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ['finance'] }),
  });
}

/**
 * Invoice lifecycle moves (finance:invoice:approve). Issuing and voiding have
 * their own endpoints; SENT / OVERDUE / CANCELLED go through /status, which
 * applies the same transition rules. PAID is never set by hand.
 */
export function useInvoiceTransition() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({
      id,
      status,
    }: {
      id: string;
      status: 'ISSUED' | 'SENT' | 'OVERDUE' | 'VOID' | 'CANCELLED';
    }) => {
      if (status === 'ISSUED')
        return (await apiClient.put(`/finance/invoices/${id}/issue`)).data.data;
      if (status === 'VOID') return (await apiClient.put(`/finance/invoices/${id}/void`)).data.data;
      return (await apiClient.put(`/finance/invoices/${id}/status`, { status })).data.data;
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ['finance'] }),
  });
}

/**
 * Record a manual payment (cash, bank transfer, card terminal…). The API client adds the
 * key that makes a repeated submit return the first recording instead of a second payment.
 */
export function useRecordPayment() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({
      id,
      ...body
    }: {
      id: string;
      /** Integer cents: money travels in minor units. */
      amountCents: number;
      method: string;
      referenceNumber?: string;
      paidAt?: string;
      /** What the page shows as paid: the server refuses the payment once that has changed. */
      expectedPaidCents: number;
    }) => {
      const { data } = await apiClient.post(`/finance/invoices/${id}/payments`, body);
      return data.data;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['finance'] });
      qc.invalidateQueries({ queryKey: ['bookings'] });
    },
  });
}

// ── Cancel a draft invoice (DELETE; issued invoices are voided instead) ──
export function useDeleteInvoice() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (id: string) => {
      await apiClient.delete(`/finance/invoices/${id}`);
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ['finance'] }),
  });
}

// ── Create invoice ──
export function useCreateInvoice() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (payload: Record<string, any>) => {
      const { data } = await apiClient.post('/finance/invoices', payload);
      return data.data;
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ['finance'] }),
  });
}

// ── Dashboard stats ──
export function useFinanceDashboardStats() {
  return useQuery({
    queryKey: ['finance', 'dashboard-stats'],
    queryFn: async () => {
      const { data } = await apiClient.get('/finance/dashboard-stats');
      return data.data as any;
    },
  });
}

// ── Payments ──
export function useFinancePayments(params?: { page?: number; limit?: number; status?: string }) {
  return useQuery({
    queryKey: ['finance', 'payments', params],
    queryFn: async () => {
      const { data } = await apiClient.get('/finance/payments', { params });
      return data.data as { items: any[]; total: number };
    },
  });
}

export function useUpdatePayment() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ id, ...body }: { id: string } & Record<string, any>) => {
      const { data } = await apiClient.put(`/finance/payments/${id}`, body);
      return data.data;
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ['finance'] }),
  });
}

/** Refund a manual payment (amount in major units; omitted = the whole refundable balance). */
export function useRefundPayment() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({
      id,
      amount,
      reason,
      expectedRefundedCents,
      idempotencyKey,
    }: {
      id: string;
      amount?: number;
      reason?: string;
      expectedRefundedCents: number;
      idempotencyKey: string;
    }) => {
      const response = await apiClient.post(
        `/finance/payments/${id}/refund`,
        { amount, reason },
        // Both are required: without them the API refuses a refund with 400 REFUND_PROTECTION_REQUIRED.
        { params: { expectedRefundedCents }, headers: { 'Idempotency-Key': idempotencyKey } },
      );
      return { ...response.data.data, replayed: isIdempotentReplay(response) };
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['finance'] });
      qc.invalidateQueries({ queryKey: ['bookings'] });
    },
  });
}

/** Invoices linked to one operator booking. */
export function useBookingInvoices(bookingId?: string) {
  return useQuery({
    queryKey: ['finance', 'invoices', 'booking', bookingId],
    queryFn: async () => {
      const { data } = await apiClient.get('/finance/invoices', {
        params: { bookingId, limit: 20 },
      });
      return data.data as { items: any[]; total: number };
    },
    enabled: !!bookingId,
  });
}

// ── Budget plans ──
export function useBudgetPlans(params?: { status?: string }) {
  return useQuery({
    queryKey: ['finance', 'budget-plans', params],
    queryFn: async () => {
      const { data } = await apiClient.get('/finance/budget-plans', { params });
      return data.data as { items: any[]; total: number };
    },
  });
}

export function useBudgetPlan(id?: string) {
  return useQuery({
    queryKey: ['finance', 'budget-plans', id],
    queryFn: async () => {
      const { data } = await apiClient.get(`/finance/budget-plans/${id}`);
      return data.data as any;
    },
    enabled: !!id,
  });
}

export function useCreateBudgetPlan() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (payload: Record<string, any>) => {
      const { data } = await apiClient.post('/finance/budget-plans', payload);
      return data.data;
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ['finance'] }),
  });
}

export function useUpdateBudgetPlan() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ id, ...body }: { id: string } & Record<string, any>) => {
      const { data } = await apiClient.put(`/finance/budget-plans/${id}`, body);
      return data.data;
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ['finance'] }),
  });
}

export function useDeleteBudgetPlan() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (id: string) => {
      await apiClient.delete(`/finance/budget-plans/${id}`);
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ['finance'] }),
  });
}
