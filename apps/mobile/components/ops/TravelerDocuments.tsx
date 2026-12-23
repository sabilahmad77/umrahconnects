import { useState } from 'react';
import * as WebBrowser from 'expo-web-browser';
import { ActivityIndicator, Alert, Pressable, StyleSheet, View } from 'react-native';
import { alertFailure, confirmAction, SmallButton } from '@/components/Actions';
import { ChipPicker, Field, FormSheet } from '@/components/Forms';
import { Card } from '@/components/UI';
import { Text } from '@/components/Type';
import { useRemoveTravelerDocument, useUploadTravelerDocument } from '@/hooks/use-api';
import { describeApiError } from '@/lib/api';
import { API_URL } from '@/lib/config';
import { openTravelerDocument, pickDocument } from '@/lib/documents';
import { resolveServerLink } from '@/lib/pure/config';
import {
  humanize, isIsoDate, isTransientFailure, type PickedFile, TRAVELER_DOCUMENT_TYPES, type TravelerDocument, travelerDocumentKind, travelerUploadLanded,
} from '@/lib/pure/documents';
import { colors, fontSize, radius, spacing } from '@/lib/theme';

const nameOf = (doc: TravelerDocument) => doc.fileName ?? humanize(doc.type);
/** Expiry is a calendar day stored at midnight UTC: read anywhere else it could show the day before. */
const day = (value: string) => new Date(value).toLocaleDateString(undefined, { timeZone: 'UTC' });

/**
 * Passport scans and other papers on a traveler record: private files, and web links recorded before files
 * could be uploaded. Uploading a file over a link takes its place.
 */
export function TravelerDocuments({ pilgrimId, documents, canEdit, onReload }: {
  pilgrimId: string; documents: TravelerDocument[]; canEdit: boolean;
  /** Reads the record again and returns its documents. */
  onReload: () => Promise<TravelerDocument[] | undefined>;
}) {
  const remove = useRemoveTravelerDocument();
  const [opening, setOpening] = useState<string | null>(null);
  const [sheet, setSheet] = useState<{ replaces: TravelerDocument | null } | null>(null);

  const open = async (doc: TravelerDocument, link: string | null) => {
    setOpening(doc.id);
    const problem = link
      ? await WebBrowser.openBrowserAsync(link).then(() => null, () => 'No browser on this device can open it.')
      : await openTravelerDocument(doc.id);
    setOpening(null);
    if (problem) Alert.alert('Could not open this document', problem);
  };

  const confirmRemove = (doc: TravelerDocument) => confirmAction(
    `Remove “${nameOf(doc)}”?`,
    travelerDocumentKind(doc) === 'link'
      ? 'The link is removed from this traveler. The file it points to is not changed.'
      : 'The stored file is deleted. This cannot be undone.',
    'Remove',
    () => remove.mutate({ pilgrimId, docId: doc.id }, { onError: alertFailure('Could not remove this document') }),
  );

  return (
    <Card>
      <View style={s.head}>
        <Text style={s.title}>Documents ({documents.length})</Text>
        {canEdit ? <SmallButton title="Add document" onPress={() => setSheet({ replaces: null })} /> : null}
      </View>
      {canEdit ? null : <Text style={s.meta}>You can open documents. Adding or replacing them needs permission to edit travelers.</Text>}
      {documents.length === 0 ? <Text style={s.meta}>None recorded. Files for a visa live on its application.</Text> : documents.map((d) => {
        const isLink = travelerDocumentKind(d) === 'link';
        const link = isLink ? resolveServerLink(d.fileUrl, { apiUrl: API_URL, isDev: __DEV__ }) : null;
        const usable = !isLink || !!link;
        const name = nameOf(d);
        const removing = remove.isPending && remove.variables?.docId === d.id;
        return (
          <View key={d.id} style={s.item}>
            <Pressable testID="document-row" disabled={!usable || !!opening} onPress={() => void open(d, link)} style={s.row}
              accessibilityRole={usable ? (isLink ? 'link' : 'button') : undefined} accessibilityLabel={usable ? `Open ${name}` : name}>
              <View style={{ flex: 1 }}>
                <Text style={s.name} numberOfLines={1}>{name}</Text>
                <Text style={s.meta}>{humanize(d.type)}{d.expiresAt ? ` · expires ${day(d.expiresAt)}` : ''}</Text>
                {isLink ? <Text style={s.meta}>{usable ? 'Web link, replace with a file' : 'Web link, cannot be opened on this device'}</Text> : null}
              </View>
              {opening === d.id ? <ActivityIndicator size="small" color={colors.brand600} /> : null}
            </Pressable>
            {canEdit ? (
              <View style={s.actions}>
                <SmallButton title="Replace" label={`Replace ${name}`} tone="quiet" disabled={remove.isPending} onPress={() => setSheet({ replaces: d })} />
                <SmallButton title="Remove" label={`Remove ${name}`} tone="danger" busy={removing} disabled={remove.isPending} onPress={() => confirmRemove(d)} />
              </View>
            ) : null}
          </View>
        );
      })}
      {sheet ? <UploadSheet pilgrimId={pilgrimId} documents={documents} replaces={sheet.replaces} onReload={onReload} onClose={() => setSheet(null)} /> : null}
    </Card>
  );
}

function UploadSheet({ pilgrimId, documents, replaces, onReload, onClose }: {
  pilgrimId: string; documents: TravelerDocument[]; replaces: TravelerDocument | null; onReload: () => Promise<TravelerDocument[] | undefined>; onClose: () => void;
}) {
  const upload = useUploadTravelerDocument();
  // What was on the record when the sheet opened: a later look tells whether an upload arrived.
  const [before] = useState(documents);
  const [type, setType] = useState<string>(replaces?.type ?? 'PASSPORT');
  const [expiresAt, setExpiresAt] = useState(replaces?.expiresAt?.slice(0, 10) ?? '');
  const [file, setFile] = useState<PickedFile | null>(null);
  const [percent, setPercent] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const choose = async () => {
    const picked = await pickDocument().catch(() => ({ kind: 'invalid' as const, message: 'The file picker could not be opened.' }));
    if (picked.kind === 'cancelled') return;
    setError(picked.kind === 'invalid' ? picked.message : null);
    if (picked.kind === 'picked') setFile(picked.file);
  };

  const submit = async () => {
    if (busy) return;
    const expires = expiresAt.trim();
    if (expires && !isIsoDate(expires)) return setError('Use the format YYYY-MM-DD for the expiry date.');
    if (!file) return setError('Choose the file to upload.');
    setError(null);
    setPercent(0);
    setBusy(true);
    try {
      await upload.mutateAsync({ pilgrimId, file, type, expiresAt: expires || undefined, replacesId: replaces?.id, onProgress: setPercent });
      onClose();
    } catch (e) {
      const failure = describeApiError(e);
      // The connection can drop after the server stored the file: look before it is sent again.
      const now = isTransientFailure(failure.kind) ? await onReload().catch(() => undefined) : undefined;
      if (travelerUploadLanded(before, now, { name: file.name, type, replacesId: replaces?.id })) onClose();
      else setError(failure.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <FormSheet title={replaces ? 'Replace document' : 'Add document'} cta="Upload" busy={busy} error={error} onClose={onClose} onSubmit={() => void submit()}>
      {replaces ? <Text style={s.hint}>The new file takes the place of “{nameOf(replaces)}”.</Text> : null}
      <ChipPicker label="Type" options={TRAVELER_DOCUMENT_TYPES} value={type} onChange={setType} format={humanize} />
      <Field label="Expires (YYYY-MM-DD)" keyboardType="numbers-and-punctuation" value={expiresAt} onChangeText={setExpiresAt} placeholder="2031-05-20" autoCapitalize="none" autoCorrect={false} />
      <View style={s.file}>
        <Text style={s.fileName} numberOfLines={2}>{file ? file.name : 'No file chosen'}</Text>
        <SmallButton title={file ? 'Change file' : 'Choose file'} tone="quiet" disabled={busy} onPress={() => void choose()} />
      </View>
      {busy ? <Text style={s.hint} accessibilityLiveRegion="polite">Uploading{percent === null ? '…' : `… ${percent}%`}</Text> : null}
      <Text style={s.hint}>PDF or image, up to 15 MB. Only people in your organization who can see travelers can open it.</Text>
    </FormSheet>
  );
}

const s = StyleSheet.create({
  head: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: spacing.md, marginBottom: spacing.sm },
  title: { fontSize: fontSize.base, fontWeight: '700', color: colors.gray800, flexShrink: 1 },
  meta: { fontSize: fontSize.xs, color: colors.gray500, marginTop: 2 },
  item: { paddingVertical: 8, borderTopWidth: 1, borderTopColor: colors.gray100, gap: spacing.sm },
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, minHeight: 44 },
  name: { fontSize: fontSize.sm, color: colors.gray800, fontWeight: '600', flexShrink: 1 },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  file: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, backgroundColor: colors.white, borderRadius: radius.lg, borderWidth: 1, borderColor: colors.gray200, padding: spacing.md },
  fileName: { flex: 1, fontSize: fontSize.sm, color: colors.gray800 },
  hint: { fontSize: fontSize.xs, color: colors.gray600, lineHeight: 18 },
});
