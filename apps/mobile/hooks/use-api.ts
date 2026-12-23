import { useMemo, useRef } from 'react';
import { useInfiniteQuery, useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { apiClient } from '@/lib/api';
import { useAuthStore } from '@/lib/auth-store';
import { atMost, newKey } from '@/lib/pure/attempts';
import { documentUploadPart, type PickedFile, uploadPercent } from '@/lib/pure/documents';
import { uniqueById } from '@/lib/pure/lists';
import { nextPageOf } from '@/lib/pure/workflow';
import type { ReportBody } from '@/lib/pure/moderation';
import { tokensFromResponse } from '@/lib/session';
import type { InvoiceTravelerView } from '@/lib/pure/operations';

// ─────────────────────────────────────────────────────────────────────────────
// Auth — the server decides who the user is (GET /auth/me after every sign-in).
// ─────────────────────────────────────────────────────────────────────────────

export function useLogin() {
  return useMutation({
    mutationFn: async (vars: { email: string; password: string; tenantId?: string }) => {
      const res = await apiClient.post('/auth/login', {
        email: vars.email, password: vars.password, ...(vars.tenantId ? { tenantId: vars.tenantId } : {}),
      });
      const tokens = tokensFromResponse(res.data);
      if (!tokens) throw new Error('The sign-in response was incomplete.');
      return useAuthStore.getState().establish(tokens);
    },
  });
}

export function useSignOut() {
  return useMutation({
    mutationFn: async () => {
      // Clears SecureStore + cached profile, empties the query cache (onSignOut listener), revokes the refresh token.
      await useAuthStore.getState().signOut();
    },
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// Pilgrims
// ─────────────────────────────────────────────────────────────────────────────
export function usePilgrims(params: any = {}) {
  return useQuery({
    queryKey: ['pilgrims', params],
    queryFn: async () => {
      const { data } = await apiClient.get('/pilgrims', { params });
      return data.data ?? data;
    },
  });
}
export function usePilgrimStats() {
  return useQuery({
    queryKey: ['pilgrims', 'stats'],
    queryFn: async () => (await apiClient.get('/pilgrims/stats')).data?.data,
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// Bookings
// ─────────────────────────────────────────────────────────────────────────────
export function useBookings(params: any = {}) {
  return useQuery({
    queryKey: ['bookings', params],
    queryFn: async () => (await apiClient.get('/bookings', { params })).data?.data,
  });
}
export function useBookingStats() {
  return useQuery({
    queryKey: ['bookings', 'stats'],
    queryFn: async () => (await apiClient.get('/bookings/stats')).data?.data,
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// Hotels
// ─────────────────────────────────────────────────────────────────────────────
export function useHotelStats() {
  return useQuery({
    queryKey: ['hotels', 'stats'],
    queryFn: async () => (await apiClient.get('/hotels/stats')).data?.data,
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// Transport
// ─────────────────────────────────────────────────────────────────────────────
export function useTransportStats() {
  return useQuery({
    queryKey: ['transport', 'stats'],
    queryFn: async () => (await apiClient.get('/transport/stats')).data?.data,
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// Compliance / Visa
// ─────────────────────────────────────────────────────────────────────────────
export function useVisas(params: any = {}) {
  return useQuery({
    queryKey: ['compliance', 'visas', params],
    queryFn: async () => (await apiClient.get('/compliance/visas', { params })).data?.data,
  });
}
export function useVisaStats() {
  return useQuery({
    queryKey: ['compliance', 'visas', 'stats'],
    queryFn: async () => (await apiClient.get('/compliance/visas/stats')).data?.data,
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// Finance
// ─────────────────────────────────────────────────────────────────────────────
export function useFinanceInvoices(params: any = {}) {
  return useQuery({
    queryKey: ['finance', 'invoices', params],
    queryFn: async () => (await apiClient.get('/finance/invoices', { params })).data?.data,
  });
}
export function useFinanceStats() {
  return useQuery({
    queryKey: ['finance', 'stats'],
    queryFn: async () => (await apiClient.get('/finance/stats')).data?.data,
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// Groups
// ─────────────────────────────────────────────────────────────────────────────
export function useGroups(params: any = {}) {
  return useQuery({
    queryKey: ['groups', params],
    queryFn: async () => (await apiClient.get('/groups', { params })).data?.data,
  });
}
/** Groups the signed-in person belongs to, with their role in each. */
export function useMyGroups() {
  return useQuery({
    queryKey: ['groups', 'mine'],
    queryFn: async () => (await apiClient.get('/groups/mine')).data?.data,
  });
}

/** Unanswered group invitations addressed to the signed-in person. */
export function useGroupInvites() {
  return useQuery({
    queryKey: ['groups', 'invites'],
    queryFn: async () => (await apiClient.get('/groups/invites/mine')).data?.data,
  });
}

export function useRespondToInvite() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (vars: { inviteId: string; accept: boolean }) =>
      (await apiClient.post(`/groups/invites/${vars.inviteId}/respond`, { accept: vars.accept })).data?.data,
    onSettled: () => qc.invalidateQueries({ queryKey: ['groups'] }),
  });
}

/** Joins or leaves a public group. The lists are re-read even after a refusal: the group may have filled up. */
export function useGroupMembership() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (vars: { groupId: string; action: 'join' | 'leave' }) =>
      (await apiClient.post(`/groups/${vars.groupId}/${vars.action}`)).data?.data,
    onSettled: () => qc.invalidateQueries({ queryKey: ['groups'] }),
  });
}

export function useGroupStats() {
  return useQuery({
    queryKey: ['groups', 'stats'],
    queryFn: async () => (await apiClient.get('/groups/stats')).data?.data,
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// Marketplace
// ─────────────────────────────────────────────────────────────────────────────
export function useMarketplaceListings(params: any = {}) {
  return useQuery({
    queryKey: ['marketplace', 'listings', params],
    queryFn: async () => (await apiClient.get('/marketplace/listings', { params })).data?.data,
  });
}
export function useMarketplaceVendors() {
  return useQuery({
    queryKey: ['marketplace', 'vendors'],
    queryFn: async () => (await apiClient.get('/marketplace/vendors')).data?.data,
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// Social
// ─────────────────────────────────────────────────────────────────────────────
export function useSocialFeed(params: any = { page: 1, limit: 20 }) {
  return useQuery({
    queryKey: ['social', 'feed', params],
    queryFn: async () => (await apiClient.get('/social/feed', { params })).data?.data,
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// Social — full set of mutations + queries
// ─────────────────────────────────────────────────────────────────────────────
export function useSocialPost(id?: string) {
  return useQuery({
    queryKey: ['social', 'post', id],
    enabled: !!id,
    queryFn: async () => (await apiClient.get(`/social/posts/${id}`)).data?.data,
  });
}

/** Posts the signed-in person saved. */
export function useSavedPosts() {
  return useQuery<any[]>({
    queryKey: ['social', 'saved'],
    queryFn: async () => (await apiClient.get('/social/saved-posts')).data?.data,
  });
}

export function useReactToPost() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (vars: { postId: string; type?: 'LIKE' | 'LOVE' | 'SHARE' }) =>
      (await apiClient.post(`/social/posts/${vars.postId}/react`, { type: vars.type ?? 'LIKE' })).data?.data,
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['social'] }); },
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// Report and block (posts, comments, messages and profiles)
// ─────────────────────────────────────────────────────────────────────────────
export function useReport() {
  return useMutation({
    mutationFn: async (body: ReportBody) => (await apiClient.post('/social/reports', body)).data?.data,
  });
}

export function useBlocks(enabled = true) {
  return useQuery({
    queryKey: ['social', 'blocks'],
    enabled,
    queryFn: async () => (await apiClient.get('/social/blocks')).data?.data,
  });
}

/** Blocking hides the person's posts and conversations, so everything social is re-read. */
export function useBlockUser() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (userId: string) => (await apiClient.post('/social/blocks', { userId })).data?.data,
    onSettled: () => {
      qc.invalidateQueries({ queryKey: ['social'] });
      qc.invalidateQueries({ queryKey: ['conversations'] });
    },
  });
}

export function useUnblockUser() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (userId: string) => (await apiClient.delete(`/social/blocks/${encodeURIComponent(userId)}`)).data?.data,
    onSettled: () => {
      qc.invalidateQueries({ queryKey: ['social'] });
      qc.invalidateQueries({ queryKey: ['conversations'] });
    },
  });
}

export function useSavePost() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (vars: { postId: string }) =>
      (await apiClient.post(`/social/posts/${vars.postId}/save`)).data?.data,
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['social'] }); },
  });
}

/** Follow or unfollow a person, by social account id. Their posts join or leave the "Following" feed. */
export function useFollow() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (vars: { accountId: string; following: boolean }) =>
      (await apiClient.post(`/social/accounts/${vars.accountId}/follow`, { following: vars.following })).data?.data,
    onSettled: () => qc.invalidateQueries({ queryKey: ['social'] }),
  });
}

export function useDiscoverPeople(params: { search?: string; limit?: number } = {}) {
  return useQuery({
    queryKey: ['social', 'discover', 'people', params],
    queryFn: async () => (await apiClient.get('/social/discover/people', { params })).data?.data,
  });
}

export function useDiscoverTrending() {
  return useQuery({
    queryKey: ['social', 'discover', 'trending'],
    queryFn: async () => (await apiClient.get('/social/discover/trending')).data?.data,
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// Messaging (DMs)
// ─────────────────────────────────────────────────────────────────────────────
export function useConversations() {
  return useQuery({
    queryKey: ['conversations'],
    queryFn: async () => (await apiClient.get('/social/conversations')).data?.data,
    refetchInterval: 15_000, // light polling for new messages
  });
}

export function useMessages(conversationId?: string) {
  return useQuery({
    queryKey: ['conversations', conversationId, 'messages'],
    enabled: !!conversationId,
    queryFn: async () => (await apiClient.get(`/social/conversations/${conversationId}/messages`)).data?.data,
    refetchInterval: 8_000,
  });
}

export function useSendMessage() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (vars: { conversationId: string; body: string }) =>
      (await apiClient.post(`/social/conversations/${vars.conversationId}/messages`, { body: vars.body })).data?.data,
    onSuccess: (_d, vars) => {
      qc.invalidateQueries({ queryKey: ['conversations', vars.conversationId, 'messages'] });
      qc.invalidateQueries({ queryKey: ['conversations'] });
    },
  });
}

export function useOpenConversation() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (recipientUserId: string) =>
      (await apiClient.post('/social/conversations/open', { recipientUserId })).data?.data,
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['conversations'] }); },
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// Connections
// ─────────────────────────────────────────────────────────────────────────────
export function useConnections() {
  return useQuery({
    queryKey: ['connections'],
    queryFn: async () => (await apiClient.get('/connections')).data?.data,
  });
}

export function usePendingConnections() {
  return useQuery({
    queryKey: ['connections', 'pending'],
    queryFn: async () => (await apiClient.get('/connections/pending')).data?.data,
  });
}

export function useRequestConnection() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (vars: { targetUserId: string; message?: string }) =>
      (await apiClient.post('/connections/request', vars)).data?.data,
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['connections'] }); },
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// Notifications
// ─────────────────────────────────────────────────────────────────────────────
export function useNotifications() {
  const list = usePagedList(['notifications'], '/notifications');
  // Every page carries the count for the whole inbox; the last one was read last.
  return { ...list, unread: (list.data?.pages.at(-1) as { unread?: number } | undefined)?.unread };
}

export function useMarkAllRead() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async () => (await apiClient.post('/notifications/read-all', {})).data?.data,
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['notifications'] }); },
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// Hotels — mutations
// ─────────────────────────────────────────────────────────────────────────────
// ─────────────────────────────────────────────────────────────────────────────
// Transport — mutations
// ─────────────────────────────────────────────────────────────────────────────
// ─────────────────────────────────────────────────────────────────────────────
// Marketplace — full
// ─────────────────────────────────────────────────────────────────────────────
export function useOpenRequests() {
  return useQuery({
    queryKey: ['marketplace', 'open'],
    queryFn: async () => (await apiClient.get('/marketplace/requests/open', { params: { limit: 50 } })).data?.data,
  });
}

export function useMyRequests() {
  return useQuery({
    queryKey: ['marketplace', 'mine'],
    queryFn: async () => (await apiClient.get('/marketplace/requests/mine', { params: { limit: 50 } })).data?.data,
  });
}

export function useMyOffers() {
  return useQuery({
    queryKey: ['marketplace', 'my-offers'],
    queryFn: async () => (await apiClient.get('/marketplace/requests/offers/mine', { params: { limit: 50 } })).data?.data,
  });
}

export function useRequestDetail(id?: string) {
  return useQuery({
    queryKey: ['marketplace', 'request', id],
    enabled: !!id,
    queryFn: async () => (await apiClient.get(`/marketplace/requests/${id}`)).data?.data,
  });
}

export function useCreateRequest() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ idempotencyKey, ...body }: { idempotencyKey: string } & Record<string, unknown>) =>
      (await apiClient.post('/marketplace/requests', body, { headers: { 'Idempotency-Key': idempotencyKey } })).data?.data,
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['marketplace'] }); },
  });
}

export function useSubmitOffer() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (vars: { requestId: string; data: any }) =>
      (await apiClient.post(`/marketplace/requests/${vars.requestId}/offers`, vars.data)).data?.data,
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['marketplace'] }); },
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// Pilgrims — mutations
// ─────────────────────────────────────────────────────────────────────────────
// ─────────────────────────────────────────────────────────────────────────────
// Groups — mutations
// ─────────────────────────────────────────────────────────────────────────────
export function useCreateGroup() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (vars: any) => (await apiClient.post('/groups', vars)).data?.data,
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['groups'] }); },
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// Bookings — mutations
// ─────────────────────────────────────────────────────────────────────────────
// ─────────────────────────────────────────────────────────────────────────────
// Finance — mutations
// ─────────────────────────────────────────────────────────────────────────────
export function useCreateInvoice() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (vars: any) => (await apiClient.post('/finance/invoices', vars)).data?.data,
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['finance'] }); },
  });
}

export function useCreateBudgetPlan() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (vars: any) => (await apiClient.post('/finance/budget-plans', vars)).data?.data,
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['finance'] }); },
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// Visa — mutations
// ─────────────────────────────────────────────────────────────────────────────
export function useCreateVisa() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (vars: any) => (await apiClient.post('/compliance/visas', vars)).data?.data,
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['compliance'] }); },
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// Admin queries (Super Admin)
// ─────────────────────────────────────────────────────────────────────────────
export function useAdminStats() {
  return useQuery({
    queryKey: ['admin', 'stats'],
    queryFn: async () => (await apiClient.get('/admin/stats')).data?.data,
  });
}

export function useAdminTenants() {
  return useQuery({
    queryKey: ['admin', 'tenants'],
    queryFn: async () => (await apiClient.get('/admin/tenants', { params: { limit: 50 } })).data?.data,
  });
}

export function useAdminKyc() {
  return useQuery({
    queryKey: ['admin', 'kyc'],
    queryFn: async () => (await apiClient.get('/admin/kyc', { params: { limit: 50 } })).data?.data,
  });
}

export function useApproveKyc() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (id: string) => (await apiClient.put(`/admin/kyc/${id}/approve`)).data?.data,
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['admin'] }); },
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// Reports
// ─────────────────────────────────────────────────────────────────────────────
export function useReportsOverview() {
  return useQuery({
    queryKey: ['reports', 'overview'],
    queryFn: async () => (await apiClient.get('/reports/overview')).data?.data,
  });
}
export function useReportsPilgrims() {
  return useQuery({
    queryKey: ['reports', 'pilgrims'],
    queryFn: async () => (await apiClient.get('/reports/pilgrims')).data?.data,
  });
}
export function useReportsBookings() {
  return useQuery({
    queryKey: ['reports', 'bookings'],
    queryFn: async () => (await apiClient.get('/reports/bookings')).data?.data,
  });
}
export function useReportsFinance() {
  return useQuery({
    queryKey: ['reports', 'finance'],
    queryFn: async () => (await apiClient.get('/reports/finance')).data?.data,
  });
}
export function useReportsVisa() {
  return useQuery({
    queryKey: ['reports', 'visa'],
    queryFn: async () => (await apiClient.get('/reports/visa')).data?.data,
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// Detail + read-only status screens
// ─────────────────────────────────────────────────────────────────────────────
export function useBooking(id?: string) {
  return useQuery({
    queryKey: ['bookings', 'detail', id],
    enabled: !!id,
    queryFn: async () => (await apiClient.get(`/bookings/${id}`)).data?.data,
  });
}

export function useInvoice(id?: string) {
  return useQuery({
    queryKey: ['finance', 'invoice', id],
    enabled: !!id,
    queryFn: async () => (await apiClient.get(`/finance/invoices/${id}`)).data?.data,
  });
}

/** Which traveler sees the invoice in their own account. */
export function useInvoiceTraveler(id: string, enabled: boolean) {
  return useQuery<InvoiceTravelerView>({
    queryKey: ['finance', 'invoice', id, 'traveler'],
    enabled,
    queryFn: async () => (await apiClient.get(`/finance/invoices/${id}/traveler`)).data?.data,
  });
}

export function useFinancePayments(params: any = {}, enabled = true) {
  return useQuery({
    queryKey: ['finance', 'payments', params],
    enabled,
    queryFn: async () => (await apiClient.get('/finance/payments', { params })).data?.data,
  });
}

export function useVisaRequests(params: any = {}, enabled = true) {
  return useQuery({
    queryKey: ['visa-requests', params],
    enabled,
    queryFn: async () => (await apiClient.get('/visa-requests', { params })).data?.data,
  });
}

export function useListing(id?: string) {
  return useQuery({
    queryKey: ['marketplace', 'listing', id],
    enabled: !!id,
    queryFn: async () => (await apiClient.get(`/marketplace/listings/${id}`)).data?.data,
  });
}

/** Bookings the signed-in person placed as a customer (traveler). */
export function useMyListingBookings(enabled = true) {
  return useQuery({
    queryKey: ['marketplace', 'bookings', 'mine'],
    enabled,
    queryFn: async () => (await apiClient.get('/marketplace/bookings/mine')).data?.data,
  });
}

export function useRequestListingBooking() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (vars: { listingId: string; idempotencyKey: string; customerName?: string; customerEmail?: string; customerPhone?: string; startDate?: string; endDate?: string; partySize?: number; notes?: string }) => {
      const { listingId, idempotencyKey, ...body } = vars;
      // The API settles a create carrying Idempotency-Key once: a retry or double tap replays the first answer.
      return (await apiClient.post(`/marketplace/listings/${listingId}/bookings`, body, { headers: { 'Idempotency-Key': idempotencyKey } })).data?.data;
    },
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['marketplace', 'bookings'] }); },
  });
}

export function useMarkNotificationsRead() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (ids: string[]) => (await apiClient.patch('/notifications/read', { ids })).data?.data,
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['notifications'] }); },
  });
}

/**
 * One write to the API; whatever depends on it is re-read afterwards, also after a refusal,
 * because the refusal usually means the screen was out of date.
 */
export function useApiAction<T = any>(...invalidates: string[]) {
  const qc = useQueryClient();
  // Sending the same thing again after a lost answer must not create it twice: the repeat carries the same key.
  const attempt = useRef<{ what: string; key: string } | null>(null);
  return useMutation({
    mutationFn: async ({ method = 'post', path, body }: { method?: 'post' | 'put' | 'patch' | 'delete'; path: string; body?: unknown }): Promise<T> => {
      if (method !== 'post') return (await apiClient.request({ method, url: path, data: body })).data?.data;
      const what = `${path} ${JSON.stringify(body ?? null)}`;
      if (attempt.current?.what !== what) attempt.current = { what, key: newKey() };
      const mine = attempt.current;
      const res = await apiClient.post(path, body, { headers: { 'Idempotency-Key': mine.key } });
      if (attempt.current === mine) attempt.current = null;
      return res.data?.data;
    },
    // The caller goes on once the lists are up to date, but a slow connection must not hold back
    // the answer, least of all an error: the lists then finish loading by themselves.
    onSettled: (_data, error) => atMost(Promise.all(invalidates.map((key) => qc.invalidateQueries({ queryKey: [key] }))), error ? 500 : 4_000),
  });
}

/** A GET whose result is `response.data.data`; `enabled: false` when the account lacks the capability (no doomed 403s). */
export function useApiGet<T = any>(path: string, params?: Record<string, unknown>, enabled = true) {
  return useQuery<T>({
    queryKey: ['get', path, params ?? null],
    enabled,
    queryFn: async () => (await apiClient.get(path, { params })).data?.data,
  });
}

/**
 * A paged list endpoint (`{ items, total }`): pages load on demand, so a long list is never
 * silently cut at the first page. `items` is everything loaded so far.
 */
export function usePagedList<T = any>(key: readonly unknown[], path: string, params: Record<string, unknown> = {}, options: { enabled?: boolean; limit?: number } = {}) {
  const { enabled = true, limit = 30 } = options;
  const query = useInfiniteQuery({
    queryKey: [...key, 'paged', params],
    enabled,
    initialPageParam: 1,
    queryFn: async ({ pageParam }): Promise<{ items?: T[]; total?: number }> =>
      (await apiClient.get(path, { params: { ...params, page: pageParam, limit } })).data?.data,
    getNextPageParam: (_last, pages) => nextPageOf(pages),
  });
  const items = useMemo(() => uniqueById((query.data?.pages ?? []).flatMap((p) => p.items ?? [])), [query.data]);
  const pages = query.data?.pages;
  return { ...query, items, total: pages?.[pages.length - 1]?.total };
}

// ─────────────────────────────────────────────────────────────────────────────
// Visa applications
// ─────────────────────────────────────────────────────────────────────────────
export function useVisa(id?: string) {
  return useQuery({
    queryKey: ['compliance', 'visas', 'detail', id],
    enabled: !!id,
    queryFn: async () => (await apiClient.get(`/compliance/visas/${id}`)).data?.data,
  });
}

/** Submit, approve, reject, cancel or a plain status move. Every one is re-read from the server afterwards. */
export function useVisaAction() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ id, action, body }: { id: string; action: 'submit' | 'approve' | 'reject' | 'cancel' | 'status'; body?: Record<string, unknown> }) => {
      if (action === 'cancel') return (await apiClient.delete(`/compliance/visas/${id}`)).data?.data;
      if (action === 'status') return (await apiClient.put(`/compliance/visas/${id}`, body)).data?.data;
      return (await apiClient.put(`/compliance/visas/${id}/${action}`, body ?? {})).data?.data;
    },
    onSettled: () => { qc.invalidateQueries({ queryKey: ['compliance'] }); },
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// Visa documents
// ─────────────────────────────────────────────────────────────────────────────
export function useVisaDocuments(visaId?: string) {
  return useQuery<any[]>({
    queryKey: ['compliance', 'visas', visaId, 'documents'],
    enabled: !!visaId,
    queryFn: async () => (await apiClient.get(`/compliance/visas/${visaId}/documents`)).data?.data,
  });
}

export function useVisaDocumentVersions(visaId: string, docId: string | null) {
  return useQuery<any[]>({
    queryKey: ['compliance', 'visas', visaId, 'documents', docId, 'versions'],
    enabled: !!docId,
    queryFn: async () => (await apiClient.get(`/compliance/visas/${visaId}/documents/${docId}/versions`)).data?.data,
  });
}

/** The organization-wide register (the server returns at most its 500 latest). */
export function useAllVisaDocuments(status?: string) {
  return useQuery<any[]>({
    queryKey: ['compliance', 'all-documents', status ?? 'ALL'],
    queryFn: async () => (await apiClient.get('/compliance/visas/documents', { params: { status } })).data?.data,
  });
}

export function useVisaDocumentStats() {
  return useQuery({
    queryKey: ['compliance', 'document-stats'],
    queryFn: async () => (await apiClient.get('/compliance/visas/documents/stats')).data?.data,
  });
}

export function useAddVisaDocument() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ visaId, idempotencyKey, ...body }: { visaId: string; idempotencyKey: string; name: string; type?: string; expiresAt?: string }) =>
      (await apiClient.post(`/compliance/visas/${visaId}/documents`, body, { headers: { 'Idempotency-Key': idempotencyKey } })).data?.data,
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['compliance'] }); },
  });
}

/** Up to 15 MB on a phone connection: far longer than the default 20 s. */
const UPLOAD_TIMEOUT_MS = 5 * 60_000;

/**
 * Uploads or replaces the file behind a document: always a new version. Resolves with the
 * document as the server stored it, and only then. Lists are refreshed even after a failure,
 * because a dropped connection can hide a file the server did store.
 */
export function useUploadVisaDocument() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ visaId, docId, file, onProgress }: { visaId: string; docId: string; file: PickedFile; onProgress?: (percent: number | null) => void }) => {
      const body = new FormData();
      // React Native's FormData streams the file from this { uri, name, type } part.
      body.append('file', documentUploadPart(file) as unknown as Blob);
      const { data } = await apiClient.post(`/compliance/visas/${visaId}/documents/${docId}/versions`, body, {
        // Replaces the client's JSON default, which would make axios serialize the form as JSON.
        headers: { 'Content-Type': 'multipart/form-data' },
        timeout: UPLOAD_TIMEOUT_MS,
        onUploadProgress: (event) => onProgress?.(uploadPercent(event.loaded, event.total)),
      });
      return data?.data;
    },
    onSettled: () => qc.invalidateQueries({ queryKey: ['compliance'] }),
  });
}

/** Uploads one public photo and returns its address. */
export function useUploadImage() {
  return useMutation({
    mutationFn: async (file: PickedFile): Promise<{ id: string; url: string }> => {
      const body = new FormData();
      const part = documentUploadPart(file);
      body.append('file', { ...part, type: file.mimeType ?? part.type } as unknown as Blob);
      return (await apiClient.post('/uploads', body, { headers: { 'Content-Type': 'multipart/form-data' }, timeout: UPLOAD_TIMEOUT_MS })).data?.data;
    },
  });
}

export function useVisaDocumentDecision() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ visaId, docId, decision, reason }: { visaId: string; docId: string; decision: 'verify' | 'reject'; reason?: string }) =>
      (await apiClient.put(`/compliance/visas/${visaId}/documents/${docId}/${decision}`, decision === 'reject' ? { reason } : {})).data?.data,
    onSettled: () => { qc.invalidateQueries({ queryKey: ['compliance'] }); },
  });
}

export function useRemoveVisaDocument() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ visaId, docId }: { visaId: string; docId: string }) =>
      (await apiClient.delete(`/compliance/visas/${visaId}/documents/${docId}`)).data?.data,
    onSettled: () => { qc.invalidateQueries({ queryKey: ['compliance'] }); },
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// Visa service requests
// ─────────────────────────────────────────────────────────────────────────────
export function useVisaRequest(id?: string) {
  return useQuery({
    queryKey: ['visa-requests', 'detail', id],
    enabled: !!id,
    queryFn: async () => (await apiClient.get(`/visa-requests/${id}`)).data?.data,
  });
}

export function useVisaRequestAssignees(enabled: boolean) {
  return useQuery<{ id: string; name: string }[]>({
    queryKey: ['visa-requests', 'assignees'],
    enabled,
    queryFn: async () => (await apiClient.get('/visa-requests/assignees')).data?.data,
  });
}

export function useCreateVisaRequest() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ idempotencyKey, ...body }: { idempotencyKey: string; subject: string; description?: string; priority?: string; category?: string }) =>
      (await apiClient.post('/visa-requests', body, { headers: { 'Idempotency-Key': idempotencyKey } })).data?.data,
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['visa-requests'] }); },
  });
}

/** Every ticket workflow route: status, assign, escalate, resolve, close, reopen. */
export function useVisaRequestAction() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ id, action, body }: { id: string; action: 'status' | 'assign' | 'escalate' | 'resolve' | 'close' | 'reopen'; body: Record<string, unknown> }) =>
      (await apiClient.put(`/visa-requests/${id}/${action}`, body)).data?.data,
    onSettled: () => { qc.invalidateQueries({ queryKey: ['visa-requests'] }); },
  });
}

export function useAddVisaRequestNote() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ id, body, visibility }: { id: string; body: string; visibility: 'INTERNAL' | 'PUBLIC' }) =>
      (await apiClient.post(`/visa-requests/${id}/notes`, { body, visibility })).data?.data,
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['visa-requests'] }); },
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// Marketplace bookings (customer) and marketplace requests
// ─────────────────────────────────────────────────────────────────────────────
export function useCancelMyListingBooking() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (id: string) => (await apiClient.post(`/marketplace/bookings/${id}/cancel`)).data?.data,
    onSettled: () => { qc.invalidateQueries({ queryKey: ['marketplace', 'bookings'] }); },
  });
}

/** Rates the seller of a completed booking; rating it again replaces the score. */
export function useRateSeller() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ vendorId, bookingId, rating }: { vendorId: string; bookingId: string; rating: number }) =>
      (await apiClient.post(`/marketplace/vendors/${vendorId}/ratings`, { bookingId, rating })).data?.data,
    onSettled: () => { qc.invalidateQueries({ queryKey: ['marketplace'] }); },
  });
}

/** Bookings on this organization's own listings. */
export function useReceivedBookings() {
  return useQuery<any[]>({
    queryKey: ['marketplace', 'bookings', 'received'],
    queryFn: async () => (await apiClient.get('/marketplace/bookings')).data?.data,
  });
}

export function useUpdateReceivedBooking() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ id, status }: { id: string; status: string }) =>
      (await apiClient.put(`/marketplace/bookings/${id}`, { status })).data?.data,
    onSettled: () => { qc.invalidateQueries({ queryKey: ['marketplace', 'bookings'] }); },
  });
}

export function useRequestOfferAction() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ requestId, offerId, action, body }: { requestId: string; offerId: string; action: 'accept' | 'reject' | 'convert-to-booking'; body?: Record<string, unknown> }) =>
      (await apiClient.post(`/marketplace/requests/${requestId}/offers/${offerId}/${action}`, body ?? {})).data?.data,
    onSettled: () => { qc.invalidateQueries({ queryKey: ['marketplace'] }); },
  });
}

export function useCloseRequest() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (id: string) => (await apiClient.post(`/marketplace/requests/${id}/close`)).data?.data,
    onSettled: () => { qc.invalidateQueries({ queryKey: ['marketplace'] }); },
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// A traveler's linked trips
// ─────────────────────────────────────────────────────────────────────────────
export function useMyTrips() {
  return useQuery<any[]>({
    queryKey: ['travelers', 'trips'],
    queryFn: async () => (await apiClient.get('/travelers/me/trips')).data?.data,
  });
}

/** Invoices organizations issued to the signed-in traveler. Read only. */
export function useMyInvoices() {
  return usePagedList(['travelers', 'invoices'], '/travelers/me/invoices', {}, { limit: 10 });
}

export function useMyInvoice(id?: string) {
  return useQuery<any>({
    queryKey: ['travelers', 'invoice', id],
    enabled: !!id,
    queryFn: async () => (await apiClient.get(`/travelers/me/invoices/${id}`)).data?.data,
  });
}

export function useUnlinkTrip() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (linkId: string) => (await apiClient.delete(`/travelers/me/links/${linkId}`)).data?.data,
    onSettled: () => { qc.invalidateQueries({ queryKey: ['travelers'] }); },
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// Details
// ─────────────────────────────────────────────────────────────────────────────
export function usePilgrim(id?: string) {
  return useQuery({
    queryKey: ['pilgrims', 'detail', id],
    enabled: !!id,
    queryFn: async () => (await apiClient.get(`/pilgrims/${id}`)).data?.data,
  });
}

/** Uploads a private file to a traveler record. With `replacesId` it takes that document's place. */
export function useUploadTravelerDocument() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ pilgrimId, file, type, expiresAt, replacesId, onProgress }: {
      pilgrimId: string; file: PickedFile; type: string; expiresAt?: string; replacesId?: string; onProgress?: (percent: number | null) => void;
    }) => {
      const body = new FormData();
      body.append('type', type);
      if (expiresAt) body.append('expiresAt', expiresAt);
      if (replacesId) body.append('replacesId', replacesId);
      body.append('file', documentUploadPart(file) as unknown as Blob);
      const { data } = await apiClient.post(`/pilgrims/${pilgrimId}/documents`, body, {
        headers: { 'Content-Type': 'multipart/form-data' },
        timeout: UPLOAD_TIMEOUT_MS,
        onUploadProgress: (event) => onProgress?.(uploadPercent(event.loaded, event.total)),
      });
      return data?.data;
    },
    onSettled: () => qc.invalidateQueries({ queryKey: ['pilgrims'] }),
  });
}

export function useRemoveTravelerDocument() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ pilgrimId, docId }: { pilgrimId: string; docId: string }) =>
      (await apiClient.delete(`/pilgrims/${pilgrimId}/documents/${docId}`)).data?.data,
    onSettled: () => qc.invalidateQueries({ queryKey: ['pilgrims'] }),
  });
}

/** A booking's invoices: where its money is actually collected. */
export function useBookingInvoices(bookingId?: string, enabled = true) {
  return useQuery<{ items: any[]; total: number }>({
    queryKey: ['finance', 'invoices', 'booking', bookingId],
    enabled: enabled && !!bookingId,
    queryFn: async () => (await apiClient.get('/finance/invoices', { params: { bookingId, limit: 20 } })).data?.data,
  });
}
