'use client';

import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { apiClient } from '@/lib/api';

// ── Stats ──
export function useAdminStats() {
  return useQuery({
    queryKey: ['admin', 'stats'],
    queryFn: async () => (await apiClient.get('/admin/stats')).data.data as any,
  });
}

// ── Tenants ──
export function useAdminTenants(params?: { status?: string; type?: string; search?: string; page?: number; limit?: number }) {
  return useQuery({
    queryKey: ['admin', 'tenants', params],
    queryFn: async () =>
      (await apiClient.get('/admin/tenants', { params })).data.data as
        { items: any[]; total: number; page: number; limit: number; totalPages: number },
  });
}
export function useAdminTenant(id?: string) {
  return useQuery({
    queryKey: ['admin', 'tenants', id],
    queryFn: async () => (await apiClient.get(`/admin/tenants/${id}`)).data.data as any,
    enabled: !!id,
  });
}
export function useSetTenantStatus() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ id, status, reason }: { id: string; status: string; reason?: string }) =>
      (await apiClient.put(`/admin/tenants/${id}/status`, { status, reason })).data.data,
    onSuccess: () => qc.invalidateQueries({ queryKey: ['admin'] }),
  });
}
export function useArchiveTenant() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (id: string) => (await apiClient.delete(`/admin/tenants/${id}`)).data.data,
    onSuccess: () => qc.invalidateQueries({ queryKey: ['admin'] }),
  });
}

// ── Users ──
export function useAdminUsers(params?: { status?: string; tenantId?: string; search?: string; page?: number; limit?: number }) {
  return useQuery({
    queryKey: ['admin', 'users', params],
    queryFn: async () =>
      (await apiClient.get('/admin/users', { params })).data.data as
        { items: any[]; total: number; page: number; limit: number; totalPages: number },
  });
}
export function useSetUserStatus() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ id, status, reason }: { id: string; status: string; reason?: string }) =>
      (await apiClient.put(`/admin/users/${id}/status`, { status, reason })).data.data,
    onSuccess: () => qc.invalidateQueries({ queryKey: ['admin'] }),
  });
}
export function useForceLogout() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (id: string) =>
      (await apiClient.post(`/admin/users/${id}/force-logout`)).data.data as { sessionsRevoked: number },
    onSuccess: () => qc.invalidateQueries({ queryKey: ['admin'] }),
  });
}

/**
 * CSV export. The endpoint streams a text/csv attachment, so the response is
 * pulled as a blob and handed to the browser as a download.
 */
export function useAdminExport() {
  return useMutation({
    mutationFn: async ({ kind, params }: { kind: 'tenants' | 'users'; params?: Record<string, unknown> }) => {
      const res = await apiClient.get(`/admin/${kind}/export`, { params, responseType: 'blob' });
      const url = URL.createObjectURL(new Blob([res.data], { type: 'text/csv;charset=utf-8' }));
      const a = document.createElement('a');
      a.href = url;
      a.download = `umrah-connect-${kind}.csv`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      return { kind };
    },
  });
}
export function useAssignUserRole() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ userId, roleId }: { userId: string; roleId: string }) =>
      (await apiClient.post(`/admin/users/${userId}/roles`, { roleId })).data.data,
    onSuccess: () => qc.invalidateQueries({ queryKey: ['admin'] }),
  });
}
export function useRemoveUserRole() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ userId, roleId }: { userId: string; roleId: string }) =>
      (await apiClient.delete(`/admin/users/${userId}/roles/${roleId}`)).data.data,
    onSuccess: () => qc.invalidateQueries({ queryKey: ['admin'] }),
  });
}

// ── KYC ──
/** A reviewer's decision on a KYC submission, from the audit trail. */
export interface KycDecision {
  decision: 'APPROVED' | 'REJECTED';
  by?: string | null;
  at: string;
  reason?: string;
  notes?: string;
}

/** KYC submissions for review, optionally for one state and/or one organization. */
export function useAdminKyc(params: { status?: string; tenantId?: string } = {}) {
  return useQuery({
    queryKey: ['admin', 'kyc', params],
    queryFn: async () => (await apiClient.get('/admin/kyc', { params })).data.data as any[],
    // A review queue must be current: organizations submit while it is open,
    // so every filter switch and every return to the tab reads it again.
    staleTime: 0,
    refetchOnWindowFocus: 'always',
  });
}
export function useApproveKyc() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ id, notes }: { id: string; notes?: string }) =>
      (await apiClient.put(`/admin/kyc/${id}/approve`, { notes })).data.data,
    onSuccess: () => qc.invalidateQueries({ queryKey: ['admin'] }),
  });
}
export function useRejectKyc() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ id, reason }: { id: string; reason: string }) =>
      (await apiClient.put(`/admin/kyc/${id}/reject`, { reason })).data.data,
    onSuccess: () => qc.invalidateQueries({ queryKey: ['admin'] }),
  });
}
export function useCreateKyc() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (body: { tenantId: string; registrySource?: string; documents?: any[] }) =>
      (await apiClient.post('/admin/kyc', body)).data.data,
    onSuccess: () => qc.invalidateQueries({ queryKey: ['admin'] }),
  });
}

// ── Roles & permissions ──
export function useAdminRoles() {
  return useQuery({
    queryKey: ['admin', 'roles'],
    queryFn: async () => (await apiClient.get('/admin/roles')).data.data as any[],
  });
}
export function useAdminRole(id?: string) {
  return useQuery({
    queryKey: ['admin', 'roles', id],
    queryFn: async () => (await apiClient.get(`/admin/roles/${id}`)).data.data as any,
    enabled: !!id,
  });
}
export function useAdminPermissions() {
  return useQuery({
    queryKey: ['admin', 'permissions'],
    queryFn: async () => (await apiClient.get('/admin/permissions')).data.data as any[],
  });
}

// ── Marketplace listings (cross-tenant) ──
export function useAdminListings(params?: { status?: string; type?: string; search?: string }) {
  return useQuery({
    queryKey: ['admin', 'listings', params],
    queryFn: async () => (await apiClient.get('/admin/listings', { params })).data.data as { items: any[]; total: number },
  });
}
export function useApproveListing() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (id: string) => (await apiClient.put(`/admin/listings/${id}/approve`)).data.data,
    onSuccess: () => qc.invalidateQueries({ queryKey: ['admin'] }),
  });
}
/** Platform takedown: the reason is shown to the seller, who cannot undo it (only a restore can). */
export function useAdminRemoveListing() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ id, reason }: { id: string; reason: string }) =>
      (await apiClient.put(`/admin/listings/${id}/take-down`, { reason })).data.data,
    onSuccess: () => qc.invalidateQueries({ queryKey: ['admin'] }),
  });
}

// ── Bookings + finance ──
export interface AdminBooking {
  id: string; tenantId: string; tenantName: string | null; bookingRef: string; status: string; currency: string;
  totalAmountCents: number; paidAmountCents: number; travelers: number;
  departureDate: string | null; returnDate: string | null; createdAt: string;
  package: { name: string; tripType: string } | null;
}
export function useAdminBookings(params?: { status?: string; tenantId?: string; search?: string; page?: number; limit?: number }) {
  return useQuery({
    queryKey: ['admin', 'bookings', params],
    queryFn: async () =>
      (await apiClient.get('/admin/bookings', { params })).data.data as
        { items: AdminBooking[]; total: number; page: number; limit: number; totalPages: number },
  });
}
export interface PlatformCurrencyTotals {
  currency: string; receivedCents: number; returnedCents: number; netCents: number; payments: number;
  outstandingCents: number; openInvoices: number;
}
export function useAdminFinance() {
  return useQuery({
    queryKey: ['admin', 'finance'],
    queryFn: async () => (await apiClient.get('/admin/finance')).data.data as { currencies: PlatformCurrencyTotals[] },
  });
}

// ── Audit logs ──
export function useAdminAuditLogs(params?: any) {
  return useQuery({
    queryKey: ['admin', 'audit-logs', params],
    queryFn: async () => (await apiClient.get('/admin/audit-logs', { params })).data.data as { items: any[]; total: number },
  });
}

// ── Settings ──
export function useAdminSettings() {
  return useQuery({
    queryKey: ['admin', 'settings'],
    queryFn: async () => (await apiClient.get('/admin/settings')).data.data as any,
  });
}
