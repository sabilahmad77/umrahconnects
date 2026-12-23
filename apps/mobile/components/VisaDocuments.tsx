import { useRef, useState } from 'react';
import { ActivityIndicator, Alert, Pressable, StyleSheet, View } from 'react-native';
import { CalendarClock, CheckCircle2, ExternalLink, FileText, History, Plus, RefreshCcw, Trash2, Upload, XCircle } from 'lucide-react-native';
import { Card, SectionTitle, Skeleton, StatusBadge } from '@/components/UI';
import { ErrorState } from '@/components/States';
import { ChipPicker, Field, FormSheet, ReasonSheet, type ReasonPrompt } from '@/components/Forms';
import {
  useAddVisaDocument, useRemoveVisaDocument, useUploadVisaDocument, useVisaDocumentDecision, useVisaDocuments, useVisaDocumentVersions,
} from '@/hooks/use-api';
import { describeApiError } from '@/lib/api';
import { openVisaDocument, pickDocument } from '@/lib/documents';
import { documentActions, humanize, isIsoDate, isTransientFailure, type PickedFile, uploadLanded, VISA_DOCUMENT_TYPES } from '@/lib/pure/documents';
import { colors, fontSize, radius, spacing } from '@/lib/theme';
import { Text } from '@/components/Type';

export const DOCUMENT_TONE: Record<string, any> = { MISSING: 'gray', RECEIVED: 'blue', VERIFIED: 'green', REJECTED: 'red', EXPIRED: 'yellow' };

const errorText = (e: unknown) => describeApiError(e).message;
const kb = (bytes?: number | null) => (bytes ? `${Math.max(1, Math.round(bytes / 1024)).toLocaleString()} KB` : null);

type UploadState =
  | { phase: 'sending'; docId: string; versionBefore: number; file: PickedFile; percent: number | null }
  | { phase: 'failed'; docId: string; versionBefore: number; file: PickedFile; message: string; retryable: boolean };

/**
 * The document workflow for one visa application: record what is required, attach each file
 * (every replacement is a new version), then verify or reject it with an attributable decision.
 * A status change appears only once the server has answered and the list has been re-read.
 */
export function VisaDocumentsPanel({ visaId, applicationStatus, canSubmit, canManage }: { visaId: string; applicationStatus?: string; canSubmit: boolean; canManage: boolean }) {
  const docs = useVisaDocuments(visaId);
  const upload = useUploadVisaDocument();
  const decide = useVisaDocumentDecision();
  const remove = useRemoveVisaDocument();
  const [current, setCurrent] = useState<UploadState | null>(null);
  const [landed, setLanded] = useState<{ docId: string; message: string } | null>(null);
  const [adding, setAdding] = useState(false);
  const [prompt, setPrompt] = useState<ReasonPrompt | null>(null);
  const [historyOf, setHistoryOf] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [opening, setOpening] = useState<string | null>(null);
  const locked = applicationStatus === 'CANCELLED';
  const items = docs.data ?? [];

  const send = async (docId: string, versionBefore: number, file: PickedFile) => {
    setLanded(null);
    setCurrent({ phase: 'sending', docId, versionBefore, file, percent: 0 });
    try {
      const saved = await upload.mutateAsync({
        visaId, docId, file,
        onProgress: (percent) => setCurrent((u) => (u?.phase === 'sending' && u.docId === docId ? { ...u, percent } : u)),
      });
      setCurrent(null);
      setLanded({ docId, message: `Saved by the server as version ${saved?.version ?? '—'}.` });
    } catch (e) {
      // The connection can drop after the server stored the file: look before offering a retry.
      const fresh = await docs.refetch().catch(() => null);
      const doc = fresh?.data?.find((d: any) => d.id === docId);
      if (uploadLanded(versionBefore, doc)) {
        setCurrent(null);
        setLanded({ docId, message: `The server did receive the file: it is version ${doc.version}.` });
      } else {
        // The server refusing this file will refuse it again; only a transient failure is worth a retry.
        setCurrent({ phase: 'failed', docId, versionBefore, file, message: errorText(e), retryable: isTransientFailure(describeApiError(e).kind) });
      }
    }
  };

  const chooseFile = async (doc: any) => {
    const picked = await pickDocument().catch(() => ({ kind: 'invalid' as const, message: 'The file picker could not be opened.' }));
    if (picked.kind === 'cancelled') return;
    if (picked.kind === 'invalid') return Alert.alert('This file cannot be uploaded', picked.message);
    void send(doc.id, doc.version ?? 0, picked.file);
  };

  const run = async (docId: string, fn: () => Promise<unknown>, failure: string) => {
    setBusy(docId);
    try { await fn(); } catch (e) { Alert.alert(failure, errorText(e)); } finally { setBusy(null); }
  };

  const open = async (docId: string, version?: number) => {
    setOpening(version === undefined ? docId : `${docId}:${version}`);
    const problem = await openVisaDocument(docId, version);
    setOpening(null);
    if (problem) Alert.alert('Could not open this file', problem);
  };

  const confirmRemove = (doc: any) => Alert.alert(
    `Remove “${doc.name}”?`,
    'The document and every stored version are deleted. This cannot be undone.',
    [
      { text: 'Keep', style: 'cancel' },
      { text: 'Remove', style: 'destructive', onPress: () => void run(doc.id, () => remove.mutateAsync({ visaId, docId: doc.id }), 'Could not remove this document') },
    ],
  );

  return (
    <View style={{ gap: spacing.sm }}>
      <View style={s.head}>
        <SectionTitle style={{ marginBottom: 0 }}>Documents{docs.data ? ` (${items.length})` : ''}</SectionTitle>
        {canSubmit && !locked ? (
          <Pressable onPress={() => setAdding(true)} style={s.addBtn} accessibilityRole="button" accessibilityLabel="Add a required document">
            <Plus color={colors.brand600} size={16} />
            <Text style={s.addText}>Add</Text>
          </Pressable>
        ) : null}
      </View>

      {locked ? <Text style={s.notice}>This application is cancelled: its documents are kept as they were.</Text>
        : !canSubmit ? <Text style={s.notice}>You can open documents. Adding or replacing them needs the visa submission permission.</Text> : null}

      {docs.isLoading ? <Skeleton h={120} style={{ borderRadius: radius.xl }} />
        : docs.isError ? <ErrorState error={docs.error} onRetry={() => void docs.refetch()} compact />
        : items.length === 0 ? (
          <Card style={{ alignItems: 'center', gap: spacing.sm }}>
            <FileText color={colors.gray300} size={32} />
            <Text style={s.emptyTitle}>No documents on this application yet</Text>
            {canSubmit && !locked ? <Text style={s.meta}>Add what the applicant must provide, then attach each file as it arrives.</Text> : null}
          </Card>
        ) : items.map((d) => {
          const can = documentActions(d, { canSubmit, canManage }, applicationStatus);
          const status = d.effectiveStatus ?? d.status;
          const here = current?.docId === d.id ? current : null;
          const uploading = here?.phase === 'sending';
          const rowBusy = busy === d.id || uploading;
          return (
            <Card key={d.id}>
              <View style={s.docHead}>
                <View style={{ flex: 1 }}>
                  <Text style={s.docName}>{d.name}</Text>
                  <Text style={s.meta}>
                    {humanize(d.type)}{d.version > 0 ? ` · v${d.version}` : ''}{kb(d.sizeBytes) ? ` · ${kb(d.sizeBytes)}` : ''}
                  </Text>
                </View>
                <StatusBadge label={humanize(status)} tone={DOCUMENT_TONE[status] ?? 'gray'} />
              </View>

              {d.expiresAt ? (
                <View style={s.expiry}>
                  <CalendarClock color={d.isExpired ? colors.red600 : colors.gray500} size={13} />
                  <Text style={[s.meta, { marginTop: 0 }, d.isExpired && { color: colors.red600, fontWeight: '600' }]}>
                    {d.isExpired ? 'Expired' : 'Expires'} {new Date(d.expiresAt).toLocaleDateString()}
                  </Text>
                </View>
              ) : null}
              {d.rejectionReason ? <Text style={s.rejected}>Rejected: {d.rejectionReason}</Text> : null}

              {here?.phase === 'sending' ? (
                <View style={s.progressBox} accessibilityLiveRegion="polite">
                  <Text style={s.meta} numberOfLines={1}>
                    Uploading {here.file.name}{here.percent === null ? '…' : `… ${here.percent}%`}
                  </Text>
                  <View style={s.progressTrack}><View style={[s.progressFill, { width: `${here.percent ?? 5}%` }]} /></View>
                </View>
              ) : null}
              {here?.phase === 'failed' ? (
                <View style={s.failedBox} accessibilityRole="alert">
                  <Text style={s.failedText}>{here.file.name} was not uploaded. {here.message}</Text>
                  <View style={s.actions}>
                    {here.retryable ? <Action label="Retry" Icon={RefreshCcw} onPress={() => void send(here.docId, here.versionBefore, here.file)} /> : null}
                    <Action label="Dismiss" Icon={XCircle} onPress={() => setCurrent(null)} />
                  </View>
                </View>
              ) : null}
              {landed && landed.docId === d.id ? <Text style={s.saved} accessibilityLiveRegion="polite">{landed.message}</Text> : null}

              <View style={s.actions}>
                {can.upload ? <Action label={d.url ? 'Replace' : 'Upload'} Icon={Upload} disabled={rowBusy || !!current} onPress={() => void chooseFile(d)} /> : null}
                {can.open ? <Action label="Open" Icon={ExternalLink} loading={opening === d.id} disabled={!!opening} onPress={() => void open(d.id)} /> : null}
                {can.verify ? <Action label="Verify" Icon={CheckCircle2} tone="green" disabled={rowBusy} onPress={() => void run(d.id, () => decide.mutateAsync({ visaId, docId: d.id, decision: 'verify' }), 'Could not verify this document')} /> : null}
                {can.reject ? (
                  <Action label="Reject" Icon={XCircle} tone="red" disabled={rowBusy} onPress={() => setPrompt({
                    title: `Reject ${d.name}`, label: 'Why is this document being rejected? *', placeholder: 'Glare hides the MRZ line', cta: 'Reject', minLength: 3,
                    onSubmit: (reason) => decide.mutateAsync({ visaId, docId: d.id, decision: 'reject', reason }),
                  })} />
                ) : null}
                <Action label={`History${d.versionCount ? ` (${d.versionCount})` : ''}`} Icon={History} onPress={() => setHistoryOf(historyOf === d.id ? null : d.id)} />
                {can.remove ? <Action label="Remove" Icon={Trash2} tone="red" disabled={rowBusy} onPress={() => confirmRemove(d)} /> : null}
              </View>

              {historyOf === d.id ? <Versions visaId={visaId} docId={d.id} opening={opening} onOpen={(v) => void open(d.id, v)} /> : null}
            </Card>
          );
        })}

      {adding ? <AddDocumentSheet visaId={visaId} onClose={() => setAdding(false)} /> : null}
      {prompt ? <ReasonSheet prompt={prompt} onClose={() => setPrompt(null)} describeError={errorText} /> : null}
    </View>
  );
}

function Versions({ visaId, docId, opening, onOpen }: { visaId: string; docId: string; opening: string | null; onOpen: (version: number) => void }) {
  const versions = useVisaDocumentVersions(visaId, docId);
  if (versions.isLoading) return <ActivityIndicator color={colors.brand500} style={{ marginTop: spacing.sm }} />;
  if (versions.isError) return <ErrorState error={versions.error} onRetry={() => void versions.refetch()} compact />;
  const rows = versions.data ?? [];
  return (
    <View style={s.versions}>
      {rows.length === 0 ? <Text style={s.meta}>No file has been attached yet.</Text> : rows.map((v) => (
        <View key={v.id} style={s.versionRow}>
          <Text style={s.versionText} numberOfLines={1}>
            v{v.version} · {v.uploadedAt ? new Date(v.uploadedAt).toLocaleDateString() : '—'} · {v.replacedAt ? 'superseded' : 'current'}{kb(v.sizeBytes) ? ` · ${kb(v.sizeBytes)}` : ''}
          </Text>
          <Pressable onPress={() => onOpen(v.version)} disabled={!!opening} accessibilityRole="button" accessibilityLabel={`Open version ${v.version}`} hitSlop={8}>
            {opening === `${docId}:${v.version}` ? <ActivityIndicator size="small" color={colors.brand600} /> : <Text style={s.versionOpen}>Open</Text>}
          </Pressable>
        </View>
      ))}
    </View>
  );
}

function AddDocumentSheet({ visaId, onClose }: { visaId: string; onClose: () => void }) {
  const add = useAddVisaDocument();
  const [name, setName] = useState('');
  const [type, setType] = useState<string>('PASSPORT');
  const [expiresAt, setExpiresAt] = useState('');
  const [touched, setTouched] = useState(false);
  const [serverError, setServerError] = useState<string | null>(null);
  // The same details retried keep one key, so a lost response cannot add the document twice.
  const attempt = useRef<{ body: string; key: string } | null>(null);
  const nameError = !name.trim() ? 'Enter the document name.' : null;
  const dateError = expiresAt.trim() && !isIsoDate(expiresAt.trim()) ? 'Use the format YYYY-MM-DD.' : null;

  const submit = async () => {
    setTouched(true);
    if (nameError || dateError || add.isPending) return;
    const vars = { visaId, name: name.trim(), type, expiresAt: expiresAt.trim() || undefined };
    const body = JSON.stringify(vars);
    if (attempt.current?.body !== body) attempt.current = { body, key: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}` };
    setServerError(null);
    try {
      await add.mutateAsync({ ...vars, idempotencyKey: attempt.current.key });
      onClose();
    } catch (e) {
      setServerError(errorText(e));
    }
  };

  return (
    <FormSheet title="Add a required document" cta="Add" busy={add.isPending} error={serverError} onClose={onClose} onSubmit={() => void submit()}>
      <Field label="Document name *" value={name} onChangeText={setName} placeholder="Passport bio page" maxLength={200} error={touched ? nameError : null} />
      <ChipPicker label="Type" options={VISA_DOCUMENT_TYPES} value={type} onChange={setType} format={humanize} />
      <Field label="Expires (YYYY-MM-DD)" keyboardType="numbers-and-punctuation" value={expiresAt} onChangeText={setExpiresAt} placeholder="2031-05-20" autoCapitalize="none" autoCorrect={false} error={touched ? dateError : null} />
    </FormSheet>
  );
}

function Action({ label, Icon, onPress, disabled, loading, tone }: { label: string; Icon: any; onPress: () => void; disabled?: boolean; loading?: boolean; tone?: 'green' | 'red' }) {
  const color = tone === 'green' ? colors.green700 : tone === 'red' ? colors.red600 : colors.gray700;
  return (
    <Pressable onPress={onPress} disabled={disabled || loading} style={[s.action, disabled && { opacity: 0.45 }]} accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ disabled: !!disabled }}>
      {loading ? <ActivityIndicator size="small" color={color} /> : <Icon color={color} size={14} />}
      <Text style={[s.actionText, { color }]}>{label}</Text>
    </Pressable>
  );
}

const s = StyleSheet.create({
  head: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  addBtn: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: spacing.md, paddingVertical: 6, borderRadius: radius.full, backgroundColor: colors.brand50 },
  addText: { color: colors.brand600, fontWeight: '700', fontSize: fontSize.sm },
  notice: { fontSize: fontSize.xs, color: colors.gray600, lineHeight: 18 },
  emptyTitle: { fontSize: fontSize.sm, fontWeight: '600', color: colors.gray700, textAlign: 'center' },
  docHead: { flexDirection: 'row', gap: spacing.md, alignItems: 'flex-start' },
  docName: { fontSize: fontSize.base, fontWeight: '600', color: colors.gray800 },
  meta: { fontSize: fontSize.xs, color: colors.gray500, marginTop: 2 },
  expiry: { flexDirection: 'row', alignItems: 'center', gap: 4, marginTop: 6 },
  rejected: { fontSize: fontSize.xs, color: colors.red600, backgroundColor: colors.red50, borderRadius: radius.md, padding: spacing.sm, marginTop: spacing.sm },
  progressBox: { marginTop: spacing.sm, gap: 4 },
  progressTrack: { height: 6, borderRadius: 3, backgroundColor: colors.gray100, overflow: 'hidden' },
  progressFill: { height: 6, borderRadius: 3, backgroundColor: colors.brand500 },
  failedBox: { marginTop: spacing.sm, backgroundColor: colors.red50, borderRadius: radius.md, padding: spacing.sm },
  failedText: { fontSize: fontSize.xs, color: colors.red600, lineHeight: 18 },
  saved: { fontSize: fontSize.xs, color: colors.green700, marginTop: spacing.sm },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: spacing.sm },
  action: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 10, paddingVertical: 7, borderRadius: radius.lg, borderWidth: 1, borderColor: colors.gray200, backgroundColor: colors.white },
  actionText: { fontSize: fontSize.xs, fontWeight: '600' },
  versions: { marginTop: spacing.sm, backgroundColor: colors.gray50, borderRadius: radius.md, padding: spacing.sm, gap: spacing.sm },
  versionRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: spacing.sm },
  versionText: { flex: 1, fontSize: fontSize.xs, color: colors.gray700 },
  versionOpen: { fontSize: fontSize.xs, color: colors.brand600, fontWeight: '600' },
});
