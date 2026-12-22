'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { blockUser, listBlocks, sendReport, unblockUser, type ReportInput } from '@/lib/safety';

export function useReport() {
  return useMutation({ mutationFn: (input: ReportInput) => sendReport(input) });
}

export function useBlocks() {
  return useQuery({ queryKey: ['social', 'blocks'], queryFn: listBlocks });
}

/** Blocking or unblocking changes whose posts, comments and conversations the server returns. */
const refreshAfterBlock = (qc: ReturnType<typeof useQueryClient>) => {
  qc.invalidateQueries({ queryKey: ['social'] });
  qc.invalidateQueries({ queryKey: ['conversations'] });
  qc.invalidateQueries({ queryKey: ['messages'] });
  qc.invalidateQueries({ queryKey: ['connections'] });
};

export function useBlockUser() {
  const qc = useQueryClient();
  return useMutation({ mutationFn: (userId: string) => blockUser(userId), onSuccess: () => refreshAfterBlock(qc) });
}

export function useUnblockUser() {
  const qc = useQueryClient();
  return useMutation({ mutationFn: (userId: string) => unblockUser(userId), onSuccess: () => refreshAfterBlock(qc) });
}
