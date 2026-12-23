'use client';

import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { apiClient } from '@/lib/api';

export function usePilgrim(id?: string) {
  return useQuery({
    queryKey: ['pilgrims', id, 'detail'],
    queryFn: async () => {
      const { data } = await apiClient.get(`/pilgrims/${id}`);
      return data.data as any;
    },
    enabled: !!id,
  });
}

/** The traveler records behind `ids`, by id. Archived records are left out. */
export function usePilgrimsById(ids: string[]) {
  const wanted = [...new Set(ids)].sort();
  return useQuery({
    queryKey: ['pilgrims', 'by-id', wanted],
    queryFn: async () => {
      const found = new Map<string, any>();
      for (let i = 0; i < wanted.length; i += 100) {
        const { data } = await apiClient.get('/pilgrims', { params: { ids: wanted.slice(i, i + 100).join(','), limit: 100 } });
        for (const p of data.data.items) found.set(p.id, p);
      }
      return found;
    },
    enabled: wanted.length > 0,
  });
}

/** Downloads every traveler the list filters match as a spreadsheet written by the server. */
export async function downloadPilgrimsCsv(params: { search?: string; status?: string }) {
  const res = await apiClient.get('/pilgrims/export', { params, responseType: 'blob' });
  const url = URL.createObjectURL(res.data as Blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `travelers-${new Date().toISOString().slice(0, 10)}.csv`;
  a.click();
  URL.revokeObjectURL(url);
}

/** `linked`: an older entry that is only a web link. An uploaded file has no `fileUrl`. */
export interface PilgrimDocument {
  id: string;
  type: string;
  fileName: string;
  fileUrl: string | null;
  linked: boolean;
  expiresAt: string | null;
  createdAt: string;
}

/** Reads the traveler's documents as they are now, and shows them. */
export function useReadPilgrimDocuments(pilgrimId: string) {
  const qc = useQueryClient();
  return async (): Promise<PilgrimDocument[] | undefined> => {
    const { data } = await apiClient.get(`/pilgrims/${pilgrimId}`);
    qc.setQueryData(['pilgrims', pilgrimId, 'detail'], data.data);
    return data.data?.documents;
  };
}

export function useUploadPilgrimDocument() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ pilgrimId, file, type, expiresAt, replacesId, onProgress }: {
      pilgrimId: string; file: File; type: string; expiresAt?: string; replacesId?: string; onProgress?: (percent: number) => void;
    }) => {
      const body = new FormData();
      body.append('type', type);
      if (expiresAt) body.append('expiresAt', expiresAt);
      if (replacesId) body.append('replacesId', replacesId);
      body.append('file', file);
      const { data } = await apiClient.post(`/pilgrims/${pilgrimId}/documents`, body, {
        headers: { 'Content-Type': 'multipart/form-data' },
        // Held below 100 until the server has stored and checked the file.
        onUploadProgress: (event) => {
          if (event.total) onProgress?.(Math.min(99, Math.round((event.loaded / event.total) * 100)));
        },
      });
      return data.data;
    },
    onSuccess: (_, vars) => qc.invalidateQueries({ queryKey: ['pilgrims', vars.pilgrimId] }),
  });
}

export function useRemovePilgrimDocument() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ pilgrimId, docId }: { pilgrimId: string; docId: string }) => {
      const { data } = await apiClient.delete(`/pilgrims/${pilgrimId}/documents/${docId}`);
      return data.data;
    },
    onSuccess: (_, vars) => qc.invalidateQueries({ queryKey: ['pilgrims', vars.pilgrimId] }),
  });
}

export function useAssignPilgrimToFamilyGroup() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ id, familyGroupId }: { id: string; familyGroupId: string | null }) => {
      const { data } = await apiClient.put(`/pilgrims/${id}/family-group`, { familyGroupId });
      return data.data;
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ['pilgrims'] }),
  });
}

export function useAssignPilgrimToBooking() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ pilgrimId, bookingId }: { pilgrimId: string; bookingId: string }) => {
      const { data } = await apiClient.post(`/pilgrims/${pilgrimId}/bookings`, { bookingId });
      return data.data;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['pilgrims'] });
      qc.invalidateQueries({ queryKey: ['bookings'] });
    },
  });
}
