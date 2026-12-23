'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiClient } from '@/lib/api';

export type ReportStatus = 'open' | 'actioned' | 'dismissed';

/** One row of `GET /social/reports` (platform administrators only). */
export interface ContentReport {
  id: string;
  targetType: 'post' | 'comment' | 'message' | 'user' | 'group_post' | 'group_comment';
  targetId: string;
  reason: string;
  note: string | null;
  status: ReportStatus;
  createdAt: string;
  resolvedAt: string | null;
  reporter: { id: string; firstName: string | null; lastName: string | null } | null;
  targetUser: { userId: string; displayName: string; isSuspended: boolean } | null;
  target: { excerpt: string; hidden: boolean; editedAfterReport?: boolean } | null;
  /** True while a removal or suspension made through this report is in force. */
  targetHidden: boolean;
}

interface ReportPage { items: ContentReport[]; total: number; page: number; limit: number; totalPages: number }

const KEY = ['admin', 'content-reports'];

export function useContentReports(params: { status: ReportStatus; page: number }) {
  return useQuery({
    queryKey: [...KEY, params],
    queryFn: async () => (await apiClient.get('/social/reports', { params })).data.data as ReportPage,
  });
}

export function useResolveReport() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ id, ...body }: { id: string; status: 'actioned' | 'dismissed'; hideTarget?: boolean }) =>
      (await apiClient.patch(`/social/reports/${id}`, body)).data.data,
    // Also after a failure: another moderator may have resolved it first.
    onSettled: () => qc.invalidateQueries({ queryKey: KEY }),
  });
}

/** Undoes a removal or suspension. The reason is kept in the audit log. */
export function useRestoreReport() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ id, reason }: { id: string; reason: string }) =>
      (await apiClient.post(`/social/reports/${id}/restore`, { reason })).data.data,
    onSettled: () => qc.invalidateQueries({ queryKey: KEY }),
  });
}

export interface BlockedTerm { id: string; term: string; createdAt: string }

const TERMS_KEY = ['admin', 'blocked-terms'];

/** Words and phrases refused in posts, comments and group discussions. */
export function useBlockedTerms() {
  return useQuery({
    queryKey: TERMS_KEY,
    queryFn: async () => (await apiClient.get('/social/blocked-terms')).data.data as BlockedTerm[],
  });
}

export function useAddBlockedTerm() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (term: string) => (await apiClient.post('/social/blocked-terms', { term })).data.data as BlockedTerm,
    onSettled: () => qc.invalidateQueries({ queryKey: TERMS_KEY }),
  });
}

export function useRemoveBlockedTerm() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (id: string) => (await apiClient.delete(`/social/blocked-terms/${id}`)).data.data,
    onSettled: () => qc.invalidateQueries({ queryKey: TERMS_KEY }),
  });
}
