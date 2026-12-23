import { useEffect, useState } from 'react';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { Alert, RefreshControl, ScrollView, StyleSheet, TouchableOpacity, View } from 'react-native';
import { Button, Card, SectionTitle, Skeleton, StatusBadge } from '@/components/UI';
import { SmallButton } from '@/components/Actions';
import { ErrorState, RequireModule, useRefresh } from '@/components/States';
import { EditNotice } from '@/components/EditNotice';
import { Field, FormSheet, ReasonSheet, type ReasonPrompt } from '@/components/Forms';
import { VisaDocumentsPanel } from '@/components/VisaDocuments';
import { useApiAction, useVisa, useVisaAction, useVisaDocuments } from '@/hooks/use-api';
import { useEditForm } from '@/hooks/use-edit-form';
import { describeApiError } from '@/lib/api';
import { useAuthStore } from '@/lib/auth-store';
import { canOpen, hasCapability } from '@/lib/pure/access';
import { dayField, saudiToday } from '@/lib/pure/dates';
import { humanize, isIsoDate } from '@/lib/pure/documents';
import { applicantBody, applicantDraft } from '@/lib/pure/operations';
import { formatMoney } from '@/lib/pure/payments';
import { visaDecisionWaiting, visaNextSteps, type VisaStep } from '@/lib/pure/workflow';
import { colors, fontSize, page, radius, spacing } from '@/lib/theme';
import { Text } from '@/components/Type';

export const VISA_STATUS_TONE: Record<string, any> = {
  NOT_STARTED: 'gray', DOCUMENTS_COLLECTING: 'yellow', SUBMITTED: 'blue', UNDER_REVIEW: 'yellow',
  APPROVED: 'green', REJECTED: 'red', EXPIRED: 'gray', CANCELLED: 'gray',
};

const date = (v?: string | null) => (v ? new Date(v).toLocaleDateString() : '—');
const applicantOf = (v: any) =>
  [v.pilgrim?.firstNameEn, v.pilgrim?.lastNameEn].filter(Boolean).join(' ') || v.applicantName || v.applicationNumber || v.externalRef || 'Applicant';

export default function VisaDetailRoute() {
  return <RequireModule module="compliance"><VisaDetail /></RequireModule>;
}

/** One visa application: its status, the next steps the server allows, and its documents. */
function VisaDetail() {
  const { id: rawId } = useLocalSearchParams<{ id: string }>();
  const id = typeof rawId === 'string' ? rawId : undefined;
  const router = useRouter();
  const profile = useAuthStore((st) => st.profile);
  const canSubmit = hasCapability(profile, 'visa:application:submit');
  const canManage = hasCapability(profile, 'visa:application:manage');
  const visa = useVisa(id);
  const docs = useVisaDocuments(id);
  const { refreshing, onRefresh } = useRefresh(visa, docs);
  const v = visa.data;
  const [editing, setEditing] = useState(false);

  return (
    <ScrollView
      style={{ backgroundColor: colors.gray50 }}
      contentContainerStyle={{ ...page, padding: spacing.lg, gap: spacing.md, paddingBottom: spacing['3xl'] }}
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} />}
      keyboardShouldPersistTaps="handled"
    >
      {visa.isLoading ? (
        <View style={{ gap: spacing.md }}>{[0, 1].map((i) => <Skeleton key={i} h={130} style={{ borderRadius: radius.xl }} />)}</View>
      ) : visa.isError ? (
        <ErrorState error={visa.error} onRetry={() => void visa.refetch()} />
      ) : v ? (
        <>
          <Card>
            <View style={s.head}>
              <View style={{ flex: 1 }}>
                <Text style={s.title}>{applicantOf(v)}</Text>
                <Text style={s.meta}>{v.visaType ?? 'Visa'}{v.applicationNumber ? ` · ${v.applicationNumber}` : ''}</Text>
              </View>
              <StatusBadge label={humanize(v.status)} tone={VISA_STATUS_TONE[v.status] ?? 'gray'} />
            </View>
            <Row label="Regulatory system" value={humanize(v.regulatorySystem)} />
            <Row label="Passport" value={v.applicantPassport || v.pilgrim?.passportNumber || 'Missing'} />
            <Row label="Nationality" value={v.applicantNationality || v.pilgrim?.nationality || 'Missing'} />
            <Row label="Assigned officer" value={v.assignedOfficer || '—'} />
            <Row label="Expected completion" value={date(v.expectedCompletionAt)} />
            <Row label="Service fee" value={formatMoney(v.priceCents, v.currency)} />
            {canSubmit && !['REJECTED', 'EXPIRED', 'CANCELLED'].includes(v.status) ? (
              <View style={{ alignItems: 'flex-start', paddingTop: spacing.sm }}><SmallButton title="Edit applicant" onPress={() => setEditing(true)} /></View>
            ) : null}
            {v.pilgrim && canOpen(profile, 'pilgrims') ? (
              <TouchableOpacity onPress={() => router.push({ pathname: '/pilgrim/[id]', params: { id: v.pilgrim.id } } as any)} style={{ paddingTop: spacing.sm }} accessibilityRole="link">
                <Text style={s.link}>Open traveler record</Text>
              </TouchableOpacity>
            ) : null}
          </Card>

          <Card>
            <Text style={s.section}>Decision</Text>
            {v.externalRef ? <Row label="Visa number" value={v.externalRef} /> : null}
            {v.approvedAt ? <Row label="Approved" value={date(v.approvedAt)} /> : null}
            {v.expiresAt ? <Row label="Valid until" value={date(v.expiresAt)} /> : null}
            {v.status === 'APPROVED' && v.expiresAt && dayField(v.expiresAt) < saudiToday() ? <Text style={s.rejected}>This visa is past its last day. Mark it expired under Next steps.</Text> : null}
            {v.rejectedAt ? <Row label="Rejected" value={date(v.rejectedAt)} /> : null}
            {v.rejectionReason ? <Text style={s.rejected}>{v.rejectionReason}</Text> : null}
            {!v.approvedAt && !v.rejectedAt ? <Text style={s.meta}>No decision yet{v.submittedAt ? ` · submitted ${date(v.submittedAt)}` : ''}.</Text> : null}
          </Card>

          <NextSteps v={v} canSubmit={canSubmit} canManage={canManage} documentsState={(docs.data ?? []).map((d) => `${d.id}:${d.status}:${d.version}`).join()} />
          <VisaDocumentsPanel visaId={v.id} applicationStatus={v.status} canSubmit={canSubmit} canManage={canManage} />
          <Timeline events={Array.isArray(v.timeline) ? v.timeline : []} />
          {editing ? <ApplicantSheet v={v} onClose={() => setEditing(false)} /> : null}
        </>
      ) : null}
    </ScrollView>
  );
}

const STEP_LABEL: Record<VisaStep, string> = {
  SUBMITTED: 'Submit application', APPROVED: 'Approve', REJECTED: 'Reject', UNDER_REVIEW: 'Mark under review',
  DOCUMENTS_COLLECTING: 'Collect documents', NOT_STARTED: 'Back to not started', EXPIRED: 'Mark visa expired', CANCELLED: 'Cancel application',
};

function NextSteps({ v, canSubmit, canManage, documentsState }: { v: any; canSubmit: boolean; canManage: boolean; documentsState: string }) {
  const action = useVisaAction();
  const [busy, setBusy] = useState<VisaStep | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [approving, setApproving] = useState(false);
  const [prompt, setPrompt] = useState<ReasonPrompt | null>(null);
  // A refusal such as "resolve this document" is out of date once the documents have changed.
  useEffect(() => { setProblem(null); }, [documentsState]);
  const caps = { canSubmit, canManage };
  const steps = visaNextSteps(v.allowedTransitions, caps, v.expiresAt);
  const waiting = visaDecisionWaiting(v.allowedTransitions, caps);
  if (!steps.length && !waiting) return null;

  const run = async (step: VisaStep, fn: () => Promise<unknown>) => {
    setBusy(step);
    setProblem(null);
    try { await fn(); } catch (e) { setProblem(describeApiError(e).message); } finally { setBusy(null); }
  };

  const onStep = (step: VisaStep) => {
    if (step === 'APPROVED') return setApproving(true);
    if (step === 'REJECTED') {
      return setPrompt({
        title: 'Reject application', label: 'Reason for rejection *', cta: 'Reject', minLength: 3,
        onSubmit: (reason) => action.mutateAsync({ id: v.id, action: 'reject', body: { reason } }),
      });
    }
    if (step === 'SUBMITTED') return void run(step, () => action.mutateAsync({ id: v.id, action: 'submit' }));
    if (step === 'CANCELLED') {
      return Alert.alert('Cancel this application?', 'The application is withdrawn and closed; its documents and timeline stay on record. This cannot be undone.', [
        { text: 'Keep', style: 'cancel' },
        { text: 'Cancel application', style: 'destructive', onPress: () => void run(step, () => action.mutateAsync({ id: v.id, action: 'cancel' })) },
      ]);
    }
    if (step === 'EXPIRED') {
      return Alert.alert('Mark this visa expired?', 'The application is closed as expired. This cannot be undone.', [
        { text: 'Keep', style: 'cancel' },
        { text: 'Mark expired', style: 'destructive', onPress: () => void run(step, () => action.mutateAsync({ id: v.id, action: 'status', body: { status: 'EXPIRED' } })) },
      ]);
    }
    return void run(step, () => action.mutateAsync({ id: v.id, action: 'status', body: { status: step } }));
  };

  return (
    <Card>
      <Text style={s.section}>Next steps</Text>
      <View style={{ gap: spacing.sm }}>
        {steps.map((step, i) => (
          <Button key={step} title={STEP_LABEL[step]} variant={i === 0 && step === 'SUBMITTED' ? 'primary' : 'secondary'} loading={busy === step} disabled={!!busy} onPress={() => onStep(step)} />
        ))}
      </View>
      {waiting ? <Text style={[s.meta, { marginTop: spacing.sm }]}>Approving or rejecting is done by an officer with the visa decision permission.</Text> : null}
      {problem ? <Text style={s.rejected} accessibilityRole="alert">{problem}</Text> : null}
      {approving ? <ApproveSheet v={v} onClose={() => setApproving(false)} /> : null}
      {prompt ? <ReasonSheet prompt={prompt} onClose={() => setPrompt(null)} describeError={(e) => describeApiError(e).message} /> : null}
    </Card>
  );
}

/** The applicant's own details: an application that came from the marketplace starts without them. */
function ApplicantSheet({ v: opened, onClose }: { v: any; onClose: () => void }) {
  const save = useApiAction('compliance');
  const { d, setD, item: v, version, error, setError, fail, notice } = useEditForm(opened, applicantDraft, `/compliance/visas/${opened.id}`);
  const field = (key: keyof typeof d) => ({ value: d[key], onChangeText: (value: string) => setD((x) => ({ ...x, [key]: value })) });
  const submit = () => {
    const result = applicantBody(d, applicantDraft(v));
    if ('problem' in result) return setError(result.problem);
    if (!Object.keys(result.body).length) return onClose();
    setError(null);
    save.mutate({ method: 'put', path: `/compliance/visas/${v.id}`, body: { ...result.body, rowVersion: version } }, { onSuccess: onClose, onError: (e) => fail(e) });
  };
  return (
    <FormSheet title="Edit applicant" cta="Save" busy={save.isPending} error={error} notice={<EditNotice notice={notice} noun="application" labels={{ name: 'Applicant name', passport: 'Passport number' }} />} onClose={onClose} onSubmit={submit}>
      <Field label="Applicant name, as in the passport" {...field('name')} maxLength={200} />
      <Field label="Passport number" {...field('passport')} autoCapitalize="characters" autoCorrect={false} />
      <Field label="Nationality (2-letter code)" {...field('nationality')} autoCapitalize="characters" placeholder="PK" />
      <Field label="Visa type" {...field('visaType')} maxLength={100} />
    </FormSheet>
  );
}

function ApproveSheet({ v, onClose }: { v: any; onClose: () => void }) {
  const action = useVisaAction();
  const [visaNumber, setVisaNumber] = useState('');
  const [expiresAt, setExpiresAt] = useState('');
  const [touched, setTouched] = useState(false);
  const [serverError, setServerError] = useState<string | null>(null);
  const today = saudiToday();
  const numberError = !visaNumber.trim() ? 'Enter the visa number issued by the regulator.' : null;
  const date_ = expiresAt.trim();
  const dateError = date_ && !isIsoDate(date_) ? 'Use the format YYYY-MM-DD.' : date_ && date_ <= today ? 'The expiry date must be in the future.' : null;

  const submit = async () => {
    setTouched(true);
    if (numberError || dateError || action.isPending) return;
    setServerError(null);
    try {
      await action.mutateAsync({ id: v.id, action: 'approve', body: { visaNumber: visaNumber.trim(), expiresAt: date_ || undefined } });
      onClose();
    } catch (e) {
      setServerError(describeApiError(e).message);
    }
  };

  return (
    <FormSheet title="Approve visa" cta="Approve" busy={action.isPending} error={serverError} onClose={onClose} onSubmit={() => void submit()}>
      <Text style={s.meta}>{applicantOf(v)}. The decision is recorded against your account and the filer is notified.</Text>
      <Field label="Visa number *" value={visaNumber} onChangeText={setVisaNumber} autoCapitalize="characters" autoCorrect={false} maxLength={100} error={touched ? numberError : null} />
      <Field label="Valid until (YYYY-MM-DD)" keyboardType="numbers-and-punctuation" value={expiresAt} onChangeText={setExpiresAt} autoCapitalize="none" autoCorrect={false} placeholder="2027-05-20" error={touched ? dateError : null} />
    </FormSheet>
  );
}

function Timeline({ events }: { events: any[] }) {
  if (!events.length) return null;
  return (
    <View>
      <SectionTitle>Timeline</SectionTitle>
      <Card>
        {[...events].reverse().map((e, i) => (
          <View key={i} style={[s.event, i > 0 && s.eventDivider]}>
            <Text style={s.eventTitle}>{humanize(e.to ?? String(e.event ?? '').replace(/^STATUS_/, ''))}</Text>
            <Text style={s.meta}>{date(e.at ?? e.timestamp)}{e.reason ? ` · ${e.reason}` : ''}</Text>
          </View>
        ))}
      </Card>
    </View>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <View style={s.row}>
      <Text style={s.label}>{label}</Text>
      <Text style={s.value} numberOfLines={2}>{value}</Text>
    </View>
  );
}

const s = StyleSheet.create({
  head: { flexDirection: 'row', gap: spacing.md, alignItems: 'flex-start', marginBottom: spacing.sm },
  title: { fontSize: fontSize.lg, fontWeight: '700', color: colors.gray900 },
  section: { fontSize: fontSize.base, fontWeight: '700', color: colors.gray800, marginBottom: spacing.sm },
  meta: { fontSize: fontSize.xs, color: colors.gray500, marginTop: 2, lineHeight: 17 },
  link: { fontSize: fontSize.sm, color: colors.brand600, fontWeight: '600' },
  row: { flexDirection: 'row', justifyContent: 'space-between', paddingVertical: 8, borderBottomWidth: 1, borderBottomColor: colors.gray100, gap: spacing.md },
  label: { fontSize: fontSize.sm, color: colors.gray500 },
  value: { fontSize: fontSize.sm, color: colors.gray800, fontWeight: '600', flexShrink: 1, textAlign: 'right' },
  rejected: { fontSize: fontSize.xs, color: colors.red600, backgroundColor: colors.red50, borderRadius: radius.md, padding: spacing.sm, marginTop: spacing.sm, lineHeight: 18 },
  event: { paddingVertical: spacing.sm },
  eventDivider: { borderTopWidth: 1, borderTopColor: colors.gray100 },
  eventTitle: { fontSize: fontSize.sm, color: colors.gray800, fontWeight: '600' },
});
