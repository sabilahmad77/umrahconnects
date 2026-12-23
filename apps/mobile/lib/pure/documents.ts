/**
 * Visa document rules the phone checks before it asks the server. The server stays
 * authoritative: it re-checks the type from the file's bytes and every permission.
 * Limits mirror platform/api/src/modules/storage (storage.service.ts, file-sniff.ts).
 *
 * Pure (no React Native imports) so it can be unit tested with node.
 */
export const DOCUMENT_MAX_BYTES = 15 * 1024 * 1024;
/** The server's type sniffing needs this many bytes; anything shorter is refused. */
export const DOCUMENT_MIN_BYTES = 12;
export const DOCUMENT_ACCEPTED_LABEL = 'a PDF or an image (JPEG, PNG, WebP, HEIC, TIFF)';

/** Extensions and their MIME types, as accepted by the server's content check. */
const EXTENSION_MIME: Readonly<Record<string, string>> = {
  pdf: 'application/pdf',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  heic: 'image/heic',
  tif: 'image/tiff',
  tiff: 'image/tiff',
};

/** What the system picker offers. */
export const DOCUMENT_PICKER_TYPES: readonly string[] = [...new Set(Object.values(EXTENSION_MIME))];

export const VISA_DOCUMENT_TYPES = [
  'PASSPORT', 'PHOTO', 'VACCINATION', 'ID_CARD', 'BIRTH_CERTIFICATE',
  'MARRIAGE_CERTIFICATE', 'MAHRAM_PROOF', 'BANK_STATEMENT', 'OTHER',
] as const;

export const VISA_DOCUMENT_STATUSES = ['MISSING', 'RECEIVED', 'VERIFIED', 'REJECTED', 'EXPIRED'] as const;

export interface PickedFile {
  name: string;
  size?: number | null;
  mimeType?: string | null;
  uri: string;
}

function extensionOf(name: string): string {
  const dot = name.lastIndexOf('.');
  return dot >= 0 ? name.slice(dot + 1).toLowerCase() : '';
}

/** Why this file would be refused, or null when it is worth sending. */
export function documentFileProblem(file: Pick<PickedFile, 'name' | 'size' | 'mimeType'>): string | null {
  const accepted = extensionOf(file.name) in EXTENSION_MIME || DOCUMENT_PICKER_TYPES.includes((file.mimeType ?? '').toLowerCase());
  if (!accepted) return `Upload ${DOCUMENT_ACCEPTED_LABEL}.`;
  if (typeof file.size === 'number') {
    if (file.size > DOCUMENT_MAX_BYTES) return `${file.name} is larger than 15 MB.`;
    if (file.size < DOCUMENT_MIN_BYTES) return `${file.name} is empty or too small to be a document.`;
  }
  return null;
}

/** Photos on public listings (the server's IMAGE_TYPES and IMAGE_MAX_BYTES). */
export const IMAGE_PICKER_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'];
export function imageFileProblem(file: Pick<PickedFile, 'name' | 'size' | 'mimeType'>): string | null {
  if (!IMAGE_PICKER_TYPES.includes((file.mimeType ?? '').toLowerCase()) && !/\.(jpe?g|png|webp|gif)$/i.test(file.name)) return 'Choose a JPEG, PNG, WebP or GIF photo.';
  return typeof file.size === 'number' && file.size > 5 * 1024 * 1024 ? `${file.name} is larger than 5 MB.` : null;
}

/** The multipart part React Native sends: it reads the bytes from `uri` itself. */
export function documentUploadPart(file: PickedFile): { uri: string; name: string; type: string } {
  const declared = (file.mimeType ?? '').toLowerCase();
  return {
    uri: file.uri,
    name: file.name,
    type: DOCUMENT_PICKER_TYPES.includes(declared) ? declared : EXTENSION_MIME[extensionOf(file.name)] ?? 'application/octet-stream',
  };
}

/** Held below 100 until the server has stored and checked the file. Null when the size is unknown. */
export function uploadPercent(loaded: number, total?: number | null): number | null {
  if (!total || total <= 0) return null;
  return Math.max(0, Math.min(99, Math.round((loaded / total) * 100)));
}

/**
 * Uploads carry no idempotency (the API exempts multipart bodies), so a dropped connection
 * can hide a stored file. Before offering a retry, the document is re-read: a higher
 * version than the attempt started from means the server has the file.
 */
export function uploadLanded(versionBefore: number, doc: { version?: number } | null | undefined): boolean {
  return typeof doc?.version === 'number' && doc.version > versionBefore;
}

/** Failures a second attempt can cure. A refusal (bad type, no permission, closed application) cannot. */
export function isTransientFailure(kind: string): boolean {
  return kind === 'network' || kind === 'server' || kind === 'unavailable' || kind === 'unknown';
}

export interface DocumentCapabilities {
  canSubmit: boolean;
  canManage: boolean;
}

export interface DocumentLike {
  status?: string;
  effectiveStatus?: string;
  url?: string | null;
  isExpired?: boolean;
}

/** Which actions to offer, matching the rules VisaDocumentsService enforces. A cancelled application is closed. */
export function documentActions(doc: DocumentLike, caps: DocumentCapabilities, applicationStatus?: string) {
  const locked = applicationStatus === 'CANCELLED';
  const status = doc.effectiveStatus ?? doc.status;
  const hasFile = !!doc.url;
  return {
    open: hasFile,
    upload: caps.canSubmit && !locked,
    verify: caps.canManage && !locked && hasFile && status !== 'VERIFIED' && !doc.isExpired,
    reject: caps.canManage && !locked && status !== 'REJECTED',
    // Removing a verified document undoes a decision, so it needs the decision capability.
    remove: caps.canSubmit && !locked && (doc.status !== 'VERIFIED' || caps.canManage),
  };
}

export type LinkProbe = 'ok' | 'expired' | 'missing' | 'failed';

/** What a look at the signed link's status means. Expired local links are 401, expired presigned ones 403. */
export function classifyLinkStatus(status: number): LinkProbe {
  if (status >= 200 && status < 300) return 'ok';
  if (status === 401 || status === 403) return 'expired';
  if (status === 404 || status === 410) return 'missing';
  return 'failed';
}

/** An empty string clears; otherwise a real calendar date in the only format the form takes. */
export function isIsoDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

export function humanize(value: unknown): string {
  const text = String(value ?? '').replace(/_/g, ' ').toLowerCase();
  return text ? text.charAt(0).toUpperCase() + text.slice(1) : '—';
}

/** The register's client-side search (the API filters it by status only). */
export function documentMatches(doc: { name?: string | null; type?: string | null; application?: { applicantName?: string | null; applicationNumber?: string | null } | null }, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  return [doc.name, doc.type, doc.application?.applicantName, doc.application?.applicationNumber]
    .some((field) => String(field ?? '').toLowerCase().includes(q));
}

/**
 * How a traveler's document opens: a private file through a signed link from the server, or a web address someone
 * recorded before files could be uploaded (`linked`; an older server sends only its `fileUrl`).
 */
export function travelerDocumentKind(doc: { linked?: boolean; fileUrl?: string | null }): 'file' | 'link' {
  return doc.linked === false ? 'file' : 'link';
}

/** Mirrors DocumentType in platform/api/src/modules/pilgrims/dto/add-document.dto.ts. */
export const TRAVELER_DOCUMENT_TYPES = ['PASSPORT', 'VISA', 'VACCINATION', 'MEDICAL', 'PHOTO', 'MAHRAM_CERT', 'NISNOMORCARD', 'OTHER'] as const;

export interface TravelerDocument {
  id: string;
  type: string;
  fileName?: string | null;
  fileUrl?: string | null;
  linked?: boolean;
  expiresAt?: string | null;
}

/**
 * Whether an upload whose answer was lost did reach the server: `now` holds a document that was not there
 * `before`, and either the one it replaces is gone or it carries the name and type that were sent.
 */
export function travelerUploadLanded(
  before: readonly TravelerDocument[], now: readonly TravelerDocument[] | null | undefined, sent: { name: string; type: string; replacesId?: string },
): boolean {
  if (!now) return false;
  const added = now.filter((doc) => doc.type === sent.type && !before.some((old) => old.id === doc.id));
  if (sent.replacesId) return added.length > 0 && !now.some((doc) => doc.id === sent.replacesId);
  return added.some((doc) => doc.fileName === sent.name);
}
