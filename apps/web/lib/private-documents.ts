import { apiClient } from './api';
import { apiErrorMessage } from './api-error';
import { hasTypedText } from './unsaved';

/**
 * Opening a stored document.
 *
 * Uploaded files are not reachable at a guessable `/uploads/...` path. The
 * record only carries an opaque `private:<key>` reference, and the file itself
 * is fetched through a short-lived signed URL that the server mints after it
 * has checked the caller may see that document. A fresh link is minted on
 * every click, so a page left open past the link lifetime (≤ 15 minutes) never
 * holds a dead link: nothing signed is ever put in an `href`.
 */

/** What the server accepts. It checks the type again from the file's bytes. */
const DOCUMENT_MAX_BYTES = 15 * 1024 * 1024;
export const DOCUMENT_ACCEPT = '.pdf,.jpg,.jpeg,.png,.webp,.heic,.tif,.tiff';

/** Why a chosen file would be refused, or null when it can be sent. */
export function documentFileProblem(file: { name: string; size: number }): string | null {
  if (file.size > DOCUMENT_MAX_BYTES) return `${file.name} is larger than 15 MB.`;
  if (!/\.(pdf|jpe?g|png|webp|heic|tiff?)$/i.test(file.name)) return 'Upload a PDF or an image (JPEG, PNG, WebP, HEIC, TIFF).';
  return null;
}

/**
 * Every stored file is sent with `Content-Disposition: attachment`, so the browser saves it and no
 * page ever shows it. It is therefore fetched from the current page: a tab opened for it would stay
 * behind, empty, and on a phone the person would be left there. The `download` attribute keeps this
 * page in place even when the file can no longer be sent.
 *
 * Browsers ignore that attribute for a file at another address, as the file storage is once live,
 * and treat it as leaving this page. With something typed and unsaved here, such a file therefore
 * gets its own tab: no false warning about leaving, and nothing lost when the file is not sent.
 */
function startDownload(url: string) {
  if (hasTypedText() && new URL(url, window.location.href).origin !== window.location.origin) {
    const tab = window.open(url, '_blank');
    if (tab) {
      tab.opener = null;
      return;
    }
    // The browser allowed no new tab: it asks before leaving, and staying keeps what is typed.
  }
  const link = document.createElement('a');
  link.href = url;
  link.download = '';
  link.hidden = true;
  document.body.appendChild(link);
  link.click();
  link.remove();
}

async function openSigned(path: string, onError?: (message: string) => void) {
  try {
    const { data } = await apiClient.get(path);
    const url = data?.data?.url as string | undefined;
    if (!url) throw new Error('The server did not return a download link');
    startDownload(url);
  } catch (e: any) {
    const message = apiErrorMessage(e, 'Could not open this document');
    if (onError) onError(message);
    else throw e;
  }
}

/** Open a visa document — the current file, or a specific historical version. */
export function openVisaDocument(docId: string, version?: number, onError?: (message: string) => void) {
  const query = version === undefined ? '' : `?version=${encodeURIComponent(String(version))}`;
  return openSigned(`/documents/visa/${docId}/url${query}`, onError);
}

/** Open an uploaded document of a traveler. */
export function openTravelerDocument(docId: string, onError?: (message: string) => void) {
  return openSigned(`/documents/traveler/${docId}/url`, onError);
}

/** Open one of an organization's KYC documents by its index in the submission. */
export function openKycDocument(kycId: string, index: number, onError?: (message: string) => void) {
  return openSigned(`/documents/kyc/${kycId}/${index}/url`, onError);
}

/**
 * True when a document record actually has a file behind it. Stored values are
 * `private:<key>` for anything uploaded since documents became private, and a
 * plain path for older rows; both mean "there is a file".
 */
export function hasStoredFile(url?: string | null): boolean {
  return typeof url === 'string' && url.length > 0;
}

/**
 * After an upload without an answer: whether the server has the file after all. `before` is what
 * the record held when the upload began, `now` what it holds, or nothing when that is unknown.
 */
export function travelerUploadLanded(
  before: readonly LandedDocument[], now: readonly LandedDocument[] | undefined, sent: { name: string; type: string; replacesId?: string },
): boolean {
  if (!now) return false;
  const added = now.filter((doc) => doc.type === sent.type && !before.some((old) => old.id === doc.id));
  if (sent.replacesId) return added.length > 0 && !now.some((doc) => doc.id === sent.replacesId);
  return added.some((doc) => doc.fileName === sent.name);
}
type LandedDocument = { id: string; type: string; fileName?: string | null };
