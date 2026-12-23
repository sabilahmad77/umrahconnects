'use client';

import { useRef, useState } from 'react';
import { CheckCircle2, Clock, XCircle } from 'lucide-react';
import { Button, FileUpload } from '@/components/ui/system';
import { apiClient } from '@/lib/api';
import { apiErrorMessage } from '@/lib/api-error';
import { formatBytes, kycFileProblem, KYC_ACCEPT, KYC_MAX_FILES } from './organization-rules';

export interface KycDocument {
  storageKey: string;
  name?: string;
  mimeType?: string;
  sizeBytes?: number;
}

interface QueuedFile {
  id: string;
  file: File;
  status: 'uploading' | 'done' | 'error';
  progress: number;
  error?: string;
  result?: KycDocument;
}

/**
 * Verification documents being attached to a submission. Each file uploads on its own with
 * progress; a failed one can be retried and any one removed before the submission is sent.
 */
export function useKycUploads() {
  const [queue, setQueue] = useState<QueuedFile[]>([]);
  const [pickError, setPickError] = useState('');
  const sequence = useRef(0);

  const update = (id: string, patch: Partial<QueuedFile>) =>
    setQueue((items) => items.map((item) => (item.id === id ? { ...item, ...patch } : item)));

  const upload = async (item: QueuedFile) => {
    update(item.id, { status: 'uploading', progress: 0, error: undefined });
    const body = new FormData();
    body.append('file', item.file);
    try {
      const { data } = await apiClient.post('/documents/kyc', body, {
        headers: { 'Content-Type': 'multipart/form-data' },
        onUploadProgress: (event) => {
          if (event.total) update(item.id, { progress: Math.min(99, Math.round((event.loaded / event.total) * 100)) });
        },
      });
      update(item.id, { status: 'done', progress: 100, result: data.data });
    } catch (e: any) {
      const message =
        e?.response?.status === 413
          ? 'This file is larger than 15 MB.'
          : apiErrorMessage(e, 'The upload failed. Check your connection and try again.');
      update(item.id, { status: 'error', error: message });
    }
  };

  const pick = (files: FileList | null) => {
    setPickError('');
    const chosen = Array.from(files ?? []);
    const room = KYC_MAX_FILES - queue.length;
    if (chosen.length > room) setPickError(`Attach at most ${KYC_MAX_FILES} documents.`);
    const refused: string[] = [];
    const accepted: QueuedFile[] = [];
    for (const file of chosen.slice(0, Math.max(0, room))) {
      const problem = kycFileProblem(file);
      if (problem) refused.push(`${file.name}: ${problem}`);
      else accepted.push({ id: `kyc-${++sequence.current}`, file, status: 'uploading', progress: 0 });
    }
    if (refused.length) setPickError(refused.join(' '));
    if (accepted.length) {
      setQueue((items) => [...items, ...accepted]);
      accepted.forEach((item) => void upload(item));
    }
  };

  const uploaded = queue.filter((item) => item.status === 'done' && item.result);
  const uploading = queue.some((item) => item.status === 'uploading');

  return {
    queue,
    uploaded,
    uploading,
    pickError,
    pick,
    retry: (item: QueuedFile) => void upload(item),
    remove: (id: string) => setQueue((items) => items.filter((other) => other.id !== id)),
    clear: () => setQueue([]),
    summary: uploading
      ? 'Uploading…'
      : uploaded.length
        ? `${uploaded.length} document${uploaded.length === 1 ? '' : 's'} ready`
        : 'No documents added yet',
  };
}

export function KycUploadField({ uploads, busy }: { uploads: ReturnType<typeof useKycUploads>; busy: boolean }) {
  const { queue, pick, pickError } = uploads;
  return (
    <>
      <div className="mt-5">
        <FileUpload
          label="Add documents"
          multiple
          accept={KYC_ACCEPT}
          disabled={busy || queue.length >= KYC_MAX_FILES}
          onChange={(e) => {
            pick(e.target.files);
            e.target.value = '';
          }}
        />
        {pickError && (
          <p role="alert" className="mt-2 text-sm text-red-700">
            {pickError}
          </p>
        )}
      </div>
      {queue.length > 0 && (
        <ul aria-label="Documents to submit" className="mt-5 space-y-3">
          {queue.map((item) => (
            <li key={item.id} className="rounded-lg border border-gray-200 p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex min-w-0 items-center gap-2">
                  {item.status === 'done' ? (
                    <CheckCircle2 aria-hidden="true" className="h-4 w-4 shrink-0 text-brand-600" />
                  ) : item.status === 'error' ? (
                    <XCircle aria-hidden="true" className="h-4 w-4 shrink-0 text-red-700" />
                  ) : (
                    <Clock aria-hidden="true" className="h-4 w-4 shrink-0 text-gray-600" />
                  )}
                  <span className="min-w-0 break-all text-sm font-medium">{item.file.name}</span>
                  <span className="text-xs text-gray-600">{formatBytes(item.file.size)}</span>
                </div>
                <div className="flex items-center gap-1">
                  {item.status === 'error' && (
                    <Button variant="quiet" onClick={() => uploads.retry(item)} aria-label={`Retry ${item.file.name}`}>
                      Retry
                    </Button>
                  )}
                  <Button
                    variant="quiet"
                    disabled={item.status === 'uploading' || busy}
                    onClick={() => uploads.remove(item.id)}
                    aria-label={`Remove ${item.file.name}`}
                  >
                    Remove
                  </Button>
                </div>
              </div>
              {item.status === 'uploading' && (
                <div
                  role="progressbar"
                  aria-label={`Uploading ${item.file.name}`}
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={item.progress}
                  className="mt-2 h-2 overflow-hidden rounded-full bg-gray-100"
                >
                  <div className="h-full bg-brand-500 transition-[width]" style={{ width: `${item.progress}%` }} />
                </div>
              )}
              {item.status === 'uploading' && <p className="mt-1 text-xs text-gray-600">Uploading… {item.progress}%</p>}
              {item.status === 'done' && <p className="mt-1 text-xs text-brand-700">Uploaded</p>}
              {item.status === 'error' && (
                <p role="alert" className="mt-1 text-xs text-red-700">
                  {item.error}
                </p>
              )}
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
