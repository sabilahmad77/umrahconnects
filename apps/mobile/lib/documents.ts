import * as DocumentPicker from 'expo-document-picker';
import * as WebBrowser from 'expo-web-browser';
import { apiClient, describeApiError } from './api';
import { API_URL } from './config';
import { resolveServerLink } from './pure/config';
import { classifyLinkStatus, DOCUMENT_PICKER_TYPES, documentFileProblem, IMAGE_PICKER_TYPES, imageFileProblem, type LinkProbe, type PickedFile } from './pure/documents';

export type PickResult =
  | { kind: 'cancelled' }
  | { kind: 'invalid'; message: string }
  | { kind: 'picked'; file: PickedFile };

/** The system file picker. No storage permission: the picker hands back a private copy of the one file chosen. */
export async function pickDocument(): Promise<PickResult> {
  const res = await DocumentPicker.getDocumentAsync({ type: [...DOCUMENT_PICKER_TYPES], multiple: false, copyToCacheDirectory: true });
  const asset = res.canceled ? null : res.assets?.[0];
  if (!asset) return { kind: 'cancelled' };
  const file: PickedFile = { name: asset.name, size: asset.size, mimeType: asset.mimeType, uri: asset.uri };
  const problem = documentFileProblem(file);
  return problem ? { kind: 'invalid', message: problem } : { kind: 'picked', file };
}

/** The status of a link without downloading it: the local route ignores Range, so stop at the headers. */
function probeLink(url: string): Promise<LinkProbe> {
  return new Promise((resolve) => {
    const xhr = new XMLHttpRequest();
    const timer = setTimeout(() => { xhr.abort(); resolve('failed'); }, 20_000);
    const done = (result: LinkProbe) => { clearTimeout(timer); resolve(result); };
    xhr.onreadystatechange = () => {
      if (xhr.readyState === xhr.HEADERS_RECEIVED && xhr.status) {
        const result = classifyLinkStatus(xhr.status);
        xhr.abort();
        done(result);
      }
    };
    xhr.onerror = () => done('failed');
    xhr.open('GET', url);
    // Presigned object storage answers with one byte; nothing else needs the body.
    xhr.setRequestHeader('Range', 'bytes=0-0');
    xhr.send();
  });
}

async function issueLink(path: string, version?: number): Promise<string> {
  const { data } = await apiClient.get(path, { params: version === undefined ? undefined : { version } });
  const url = resolveServerLink(data?.data?.url, { apiUrl: API_URL, isDev: __DEV__ });
  if (!url) throw new DocumentOpenError('The server did not return a usable link for this file.');
  return url;
}

class DocumentOpenError extends Error {}

/**
 * Opens one file through a short-lived signed link in the system browser, or says why it
 * cannot. A new link is requested every time (each is audited and lasts minutes) and is
 * never stored. Returns the message to show, or null when the browser opened.
 */
async function openStoredFile(path: string, version?: number): Promise<string | null> {
  try {
    let url = await issueLink(path, version);
    let state = await probeLink(url);
    // The clock can run out between issuing and opening: a fresh link settles it once.
    if (state === 'expired') {
      url = await issueLink(path, version);
      state = await probeLink(url);
    }
    if (state === 'missing') return 'The file is no longer in storage. Upload it again to replace it.';
    if (state === 'expired') return 'The link to this file was refused. Try again.';
    if (state === 'failed') return 'Could not reach the file. Check your connection and try again.';
    await WebBrowser.openBrowserAsync(url);
    return null;
  } catch (e) {
    if (e instanceof DocumentOpenError) return e.message;
    return describeApiError(e).message;
  }
}

export const openVisaDocument = (docId: string, version?: number) => openStoredFile(`/documents/visa/${docId}/url`, version);
export const openTravelerDocument = (docId: string) => openStoredFile(`/documents/traveler/${docId}/url`);

/** One photo for a public listing, from the system file picker. The server checks it again by content. */
export async function pickImage(): Promise<PickResult> {
  const res = await DocumentPicker.getDocumentAsync({ type: [...IMAGE_PICKER_TYPES], multiple: false, copyToCacheDirectory: true });
  const asset = res.canceled ? null : res.assets?.[0];
  if (!asset) return { kind: 'cancelled' };
  const file: PickedFile = { name: asset.name, size: asset.size, mimeType: asset.mimeType, uri: asset.uri };
  const problem = imageFileProblem(file);
  return problem ? { kind: 'invalid', message: problem } : { kind: 'picked', file };
}
