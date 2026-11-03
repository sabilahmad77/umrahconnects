import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { apiClient } from '@/lib/api';
import { useAuthStore } from '@/lib/auth-store';
import { tokensFromResponse } from '@/lib/session';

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
export function useHotels(params: any = {}) {
  return useQuery({
    queryKey: ['hotels', params],
    queryFn: async () => (await apiClient.get('/hotels', { params })).data?.data,
  });
}
export function useHotelStats() {
  return useQuery({
    queryKey: ['hotels', 'stats'],
    queryFn: async () => (await apiClient.get('/hotels/stats')).data?.data,
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// Transport
// ─────────────────────────────────────────────────────────────────────────────
export function useTransportVehicles() {
  return useQuery({
    queryKey: ['transport', 'vehicles'],
    queryFn: async () => (await apiClient.get('/transport/vehicles')).data?.data,
  });
}
export function useTransportDrivers() {
  return useQuery({
    queryKey: ['transport', 'drivers'],
    queryFn: async () => (await apiClient.get('/transport/drivers')).data?.data,
  });
}
export function useTransportRoutes() {
  return useQuery({
    queryKey: ['transport', 'routes'],
    queryFn: async () => (await apiClient.get('/transport/routes')).data?.data,
  });
}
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

export function useCreatePost() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (vars: { content: string; visibility?: string; type?: string }) =>
      // Backend PostType enum default is 'UPDATE'; don't pass invalid 'TEXT'
      (await apiClient.post('/social/posts', { visibility: 'PUBLIC', type: 'UPDATE', ...vars })).data?.data,
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['social'] }); },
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

export function usePostComments(postId?: string) {
  return useQuery({
    queryKey: ['social', 'post', postId, 'comments'],
    enabled: !!postId,
    queryFn: async () => {
      // Backend doesn't have a dedicated /comments endpoint — the post detail returns
      // comments inline. Fetch the post and shape the response like a list.
      const res = await apiClient.get(`/social/posts/${postId}`);
      const post = res.data?.data ?? res.data;
      return { items: post?.comments ?? [] };
    },
  });
}

export function useAddComment() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (vars: { postId: string; body: string }) =>
      (await apiClient.post(`/social/posts/${vars.postId}/comments`, { body: vars.body, content: vars.body })).data?.data,
    onSuccess: (_d, vars) => {
      qc.invalidateQueries({ queryKey: ['social', 'post', vars.postId, 'comments'] });
      qc.invalidateQueries({ queryKey: ['social', 'feed'] });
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

export function useDiscoverPeople() {
  return useQuery({
    queryKey: ['social', 'discover', 'people'],
    queryFn: async () => (await apiClient.get('/social/discover/people')).data?.data,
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
  return useQuery({
    queryKey: ['notifications'],
    queryFn: async () => (await apiClient.get('/notifications', { params: { limit: 50 } })).data?.data,
  });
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
export function useCreateHotel() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (vars: any) => (await apiClient.post('/hotels', vars)).data?.data,
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['hotels'] }); },
  });
}

export function useUpdateHotel() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (vars: { id: string; data: any }) =>
      (await apiClient.put(`/hotels/${vars.id}`, vars.data)).data?.data,
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['hotels'] }); },
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// Transport — mutations
// ─────────────────────────────────────────────────────────────────────────────
export function useCreateVehicle() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (vars: any) => (await apiClient.post('/transport/vehicles', vars)).data?.data,
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['transport'] }); },
  });
}

export function useCreateDriver() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (vars: any) => (await apiClient.post('/transport/drivers', vars)).data?.data,
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['transport'] }); },
  });
}

export function useCreateRoute() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (vars: any) => (await apiClient.post('/transport/routes', vars)).data?.data,
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['transport'] }); },
  });
}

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
    mutationFn: async (vars: any) =>
      (await apiClient.post('/marketplace/requests', vars)).data?.data,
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
export function useCreatePilgrim() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (vars: any) => (await apiClient.post('/pilgrims', vars)).data?.data,
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['pilgrims'] }); },
  });
}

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
export function useCreateBooking() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (vars: any) => (await apiClient.post('/bookings', vars)).data?.data,
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['bookings'] }); },
  });
}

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
    mutationFn: async (vars: { listingId: string; idempotencyKey: string; startDate?: string; endDate?: string; partySize?: number; notes?: string }) => {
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

/** A GET whose result is `response.data.data`; `enabled: false` when the account lacks the capability (no doomed 403s). */
export function useApiGet<T = any>(path: string, params?: Record<string, unknown>, enabled = true) {
  return useQuery<T>({
    queryKey: ['get', path, params ?? null],
    enabled,
    queryFn: async () => (await apiClient.get(path, { params })).data?.data,
  });
}
