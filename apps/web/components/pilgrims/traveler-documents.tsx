'use client';

import { useRef, useState } from 'react';
import { Download, ExternalLink, Paperclip, Trash2, Upload } from 'lucide-react';
import { toast } from 'sonner';
import { Button, Input, Select } from '@/components/ui/system';
import { useConfirm } from '@/components/ui/confirm-dialog';
import { FormField } from '@/components/hotels/hotel-form';
import { ReadOnlyNotice } from '@/components/dashboard/read-only-notice';
import { useCapabilities } from '@/hooks/use-capabilities';
import { useReadPilgrimDocuments, useRemovePilgrimDocument, useUploadPilgrimDocument, type PilgrimDocument } from '@/hooks/use-pilgrims';
import { apiErrorMessage, writeOutcomeUnknown } from '@/lib/api-error';
import { DOCUMENT_ACCEPT, documentFileProblem, openTravelerDocument, travelerUploadLanded } from '@/lib/private-documents';
import { humanizeStatus } from '@/lib/statuses';

// Mirrors DocumentType in platform/api/src/modules/pilgrims/dto/add-document.dto.ts.
const DOC_TYPES = ['PASSPORT', 'VISA', 'VACCINATION', 'MEDICAL', 'PHOTO', 'MAHRAM_CERT', 'NISNOMORCARD', 'OTHER'];

const day = (value: string) => new Date(value).toLocaleDateString('en-GB', { timeZone: 'UTC' });
const SMALL = 'text-xs px-2.5 py-1.5 min-h-0';

/**
 * Passport scans and other papers on a traveler record. A file is stored privately and opens
 * through a short-lived link. Older entries can still be plain web links: they are marked, and
 * uploading the file takes their place.
 */
export function TravelerDocuments({ pilgrimId, documents }: { pilgrimId: string; documents: PilgrimDocument[] }) {
  const { ready, can } = useCapabilities();
  const canEdit = can('crm:pilgrim:update');
  const upload = useUploadPilgrimDocument();
  const readDocuments = useReadPilgrimDocuments(pilgrimId);
  const remove = useRemovePilgrimDocument();
  const { ask, dialog } = useConfirm();
  const [type, setType] = useState('PASSPORT');
  const [expiresAt, setExpiresAt] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [fileError, setFileError] = useState('');
  /** What is being sent: a document's id when it is replaced, "new" for the form. */
  const [progress, setProgress] = useState<{ id: string; percent: number } | null>(null);
  const newFile = useRef<HTMLInputElement | null>(null);
  const replacements = useRef<Record<string, HTMLInputElement | null>>({});
  const busy = upload.isPending || remove.isPending;
  const linked = documents.filter((d) => d.linked).length;

  const send = async (id: string, body: { file: File; type: string; expiresAt?: string; replacesId?: string }) => {
    setProgress({ id, percent: 0 });
    const before = documents;
    try {
      await upload.mutateAsync({ pilgrimId, ...body, onProgress: (percent) => setProgress({ id, percent }) });
      toast.success(body.replacesId ? 'Document replaced' : 'Document uploaded');
      return true;
    } catch (e) {
      // The connection can drop after the server stored the file: look before it is sent again.
      const now = writeOutcomeUnknown(e) ? await readDocuments().catch(() => undefined) : undefined;
      if (travelerUploadLanded(before, now, { name: body.file.name, type: body.type, replacesId: body.replacesId })) {
        toast.success('The server did receive the file, so it is saved.');
        return true;
      }
      toast.error(apiErrorMessage(e, 'The document could not be uploaded. Try again.'));
      return false;
    } finally {
      setProgress(null);
    }
  };

  const addNew = async () => {
    const problem = file ? documentFileProblem(file) : 'Choose the file to upload.';
    setFileError(problem ?? '');
    if (!file || problem) return;
    if (!(await send('new', { file, type, expiresAt: expiresAt || undefined }))) return;
    setFile(null);
    setExpiresAt('');
    if (newFile.current) newFile.current.value = '';
  };

  const replace = async (doc: PilgrimDocument, picked?: File | null) => {
    if (!picked) return;
    const problem = documentFileProblem(picked);
    if (problem) toast.error(problem);
    else await send(doc.id, { file: picked, type: doc.type, expiresAt: doc.expiresAt?.slice(0, 10), replacesId: doc.id });
    // The same file can be chosen again after a failure.
    const input = replacements.current[doc.id];
    if (input) input.value = '';
  };

  const removeDoc = async (doc: PilgrimDocument) => {
    const sure = await ask({
      title: `Remove “${doc.fileName}”?`,
      body: doc.linked ? 'The link is removed from this traveler. The file it points to is not changed.' : 'The stored file is deleted. This cannot be undone.',
      cta: 'Remove document',
    });
    if (!sure) return;
    try {
      await remove.mutateAsync({ pilgrimId, docId: doc.id });
      toast.success('Document removed');
    } catch (e) {
      toast.error(apiErrorMessage(e, 'The document could not be removed. Try again.'));
    }
  };

  const status = (id: string) =>
    progress?.id === id ? <span role="status" className="text-xs tabular-nums text-gray-600">Uploading… {progress.percent}%</span> : null;

  return (
    <div className="space-y-4">
      {ready && !canEdit ? <ReadOnlyNotice>You can open documents. Adding or replacing them needs permission to edit travelers.</ReadOnlyNotice> : null}

      {canEdit && (
        <form noValidate onSubmit={(e) => { e.preventDefault(); void addNew(); }} className="bg-white rounded-xl border border-gray-200 p-5">
          <h2 className="text-sm font-bold text-gray-900 inline-flex items-center gap-2"><Upload className="h-4 w-4" /> Upload document</h2>
          <p className="text-xs text-gray-600 mt-1 mb-3">PDF or image, up to 15 MB. Only people in your organization who can see travelers can open it.</p>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <FormField label="Type">{(p) => <Select {...p} value={type} onChange={(e) => setType(e.target.value)}>{DOC_TYPES.map((t) => <option key={t} value={t}>{humanizeStatus(t)}</option>)}</Select>}</FormField>
            <FormField label="Expires (optional)">{(p) => <Input {...p} type="date" value={expiresAt} onChange={(e) => setExpiresAt(e.target.value)} />}</FormField>
            <div className="sm:col-span-2">
              <FormField label="File *" error={fileError}>
                {(p) => <input {...p} ref={newFile} type="file" accept={DOCUMENT_ACCEPT} onChange={(e) => { setFile(e.target.files?.[0] ?? null); setFileError(''); }} className="block w-full text-sm text-gray-700 file:mr-3 file:rounded-lg file:border file:border-gray-500 file:bg-white file:px-3 file:py-2 file:text-sm file:font-medium" />}
              </FormField>
            </div>
          </div>
          <div className="flex items-center justify-end gap-3 mt-3">
            {status('new')}
            <Button type="submit" busy={progress?.id === 'new'} disabled={busy}><Upload className="h-4 w-4" /> Upload</Button>
          </div>
        </form>
      )}

      <div className="bg-white rounded-xl border border-gray-200">
        <div className="p-4 border-b border-gray-200">
          <h2 className="text-sm font-bold text-gray-900">Documents ({documents.length})</h2>
          {linked > 0 && (
            <p className="text-xs text-gray-700 mt-1">
              {linked === 1 ? '1 document is' : `${linked} documents are`} only a web link, which anyone who has the address may be able to open. {canEdit ? 'Upload the file to replace it.' : ''}
            </p>
          )}
        </div>
        {documents.length === 0 ? (
          <div className="py-10 text-center text-sm text-gray-600">No documents on file</div>
        ) : (
          <ul className="divide-y divide-gray-100">
            {documents.map((d) => (
              <li key={d.id} className="p-4 flex items-start justify-between gap-3 flex-wrap">
                <div className="flex items-start gap-3 min-w-0">
                  <Paperclip className="h-4 w-4 mt-0.5 text-brand-500 shrink-0" />
                  <div className="min-w-0">
                    <p className="text-sm font-medium text-gray-900 break-words">
                      <bdi>{d.fileName || 'Document'}</bdi>
                      {d.linked && <span className="ms-2 text-xs px-2 py-0.5 rounded-full font-medium bg-amber-100 text-amber-900 whitespace-nowrap">Web link</span>}
                    </p>
                    <p className="text-xs text-gray-600">{humanizeStatus(d.type)} · added {day(d.createdAt)}{d.expiresAt && ` · expires ${day(d.expiresAt)}`}</p>
                  </div>
                </div>
                <div className="flex items-center gap-1.5 flex-wrap">
                  {status(d.id)}
                  {d.linked ? (
                    <a href={d.fileUrl ?? undefined} target="_blank" rel="noopener noreferrer" aria-label={`Open the web link for ${d.fileName}`} className="inline-flex items-center gap-1.5 rounded-lg border border-gray-500 bg-white text-xs font-medium text-gray-800 px-2.5 py-1.5 hover:bg-gray-50">
                      <ExternalLink className="h-3.5 w-3.5" /> Open link
                    </a>
                  ) : (
                    <Button variant="secondary" type="button" className={SMALL} aria-label={`Open ${d.fileName}`} onClick={() => openTravelerDocument(d.id, (m) => toast.error(m))}>
                      <Download className="h-3.5 w-3.5" /> Open
                    </Button>
                  )}
                  {canEdit && (
                    <>
                      <input ref={(el) => { replacements.current[d.id] = el; }} type="file" className="hidden" accept={DOCUMENT_ACCEPT} aria-label={`New file for ${d.fileName}`} onChange={(e) => void replace(d, e.target.files?.[0])} />
                      <Button variant="secondary" type="button" className={SMALL} busy={progress?.id === d.id} disabled={busy} aria-label={`Replace ${d.fileName}`} onClick={() => replacements.current[d.id]?.click()}>
                        <Upload className="h-3.5 w-3.5" /> {d.linked ? 'Replace with a file' : 'Replace'}
                      </Button>
                      <Button variant="quiet" type="button" disabled={busy} aria-label={`Remove ${d.fileName}`} className="p-1.5 min-h-0 rounded hover:bg-red-50 text-red-700" onClick={() => void removeDoc(d)}>
                        <Trash2 className="h-3.5 w-3.5" />
                      </Button>
                    </>
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>
      {dialog}
    </div>
  );
}
