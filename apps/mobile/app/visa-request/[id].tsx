import { useState } from 'react';
import { useLocalSearchParams } from 'expo-router';
import { ActivityIndicator, Pressable, RefreshControl, ScrollView, StyleSheet, View } from 'react-native';
import { Button, Card, Skeleton, StatusBadge } from '@/components/UI';
import { ErrorState, RequireModule, useRefresh } from '@/components/States';
import { ReasonSheet, type ReasonPrompt } from '@/components/Forms';
import { useAddVisaRequestNote, useVisaRequest, useVisaRequestAction, useVisaRequestAssignees } from '@/hooks/use-api';
import { describeApiError } from '@/lib/api';
import { useAuthStore } from '@/lib/auth-store';
import { hasCapability } from '@/lib/pure/access';
import { humanize } from '@/lib/pure/documents';
import { ticketActions } from '@/lib/pure/workflow';
import { colors, fontSize, page, radius, spacing } from '@/lib/theme';
import { FormScreen, FormScroll } from '@/components/Keyboard';
import { Text, TextInput } from '@/components/Type';

export const REQUEST_TONE: Record<string, any> = {
  OPEN: 'blue', IN_PROGRESS: 'yellow', WAITING_ON_CUSTOMER: 'purple', ESCALATED: 'red', RESOLVED: 'green', CLOSED: 'gray',
};

const when = (v?: string | null) => (v ? new Date(v).toLocaleString() : '—');

export default function VisaRequestRoute() {
  return <RequireModule module="compliance"><VisaRequestDetail /></RequireModule>;
}

/** One service ticket (distinct from the visa filing): its workflow, notes and timeline. */
function VisaRequestDetail() {
  const { id: rawId } = useLocalSearchParams<{ id: string }>();
  const id = typeof rawId === 'string' ? rawId : undefined;
  const profile = useAuthStore((st) => st.profile);
  const caps = { canSubmit: hasCapability(profile, 'visa:application:submit'), canManage: hasCapability(profile, 'visa:application:manage') };
  const ticket = useVisaRequest(id);
  const action = useVisaRequestAction();
  const assignees = useVisaRequestAssignees(caps.canManage);
  const addNote = useAddVisaRequestNote();
  const { refreshing, onRefresh } = useRefresh(ticket);
  const [busy, setBusy] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [prompt, setPrompt] = useState<ReasonPrompt | null>(null);
  const [note, setNote] = useState('');
  const [visibility, setVisibility] = useState<'INTERNAL' | 'PUBLIC'>('INTERNAL');
  const t = ticket.data;
  const can = t ? ticketActions(t.status, caps) : null;

  const run = async (key: string, fn: () => Promise<unknown>) => {
    setBusy(key);
    setProblem(null);
    try { await fn(); } catch (e) { setProblem(describeApiError(e).message); } finally { setBusy(null); }
  };

  const reason = (title: string, label: string, cta: string, minLength: number, send: (value: string) => Promise<unknown>) =>
    setPrompt({ title, label, cta, minLength, onSubmit: send });

  const sendNote = () => {
    if (!id || !note.trim()) return;
    void run('NOTE', async () => {
      await addNote.mutateAsync({ id, body: note.trim(), visibility });
      setNote('');
    });
  };

  return (
    <FormScreen>
      <FormScroll
        style={{ backgroundColor: colors.gray50 }}
        contentContainerStyle={{ ...page, padding: spacing.lg, gap: spacing.md, paddingBottom: spacing['3xl'] }}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} />}
      >
        {ticket.isLoading ? <Skeleton h={160} style={{ borderRadius: radius.xl }} />
          : ticket.isError ? <ErrorState error={ticket.error} onRetry={() => void ticket.refetch()} />
          : t && can && id ? (
            <>
              <Card>
                <Text style={s.ref}>{t.ticketNumber}</Text>
                <Text style={s.title}>{t.subject}</Text>
                <View style={s.badges}>
                  <StatusBadge label={humanize(t.status)} tone={REQUEST_TONE[t.status] ?? 'gray'} />
                  <StatusBadge label={humanize(t.priority)} tone={t.priority === 'URGENT' ? 'red' : t.priority === 'HIGH' ? 'yellow' : 'gray'} />
                  <StatusBadge label={humanize(t.category)} />
                  {t.isOverdue ? <StatusBadge label="Overdue" tone="red" /> : null}
                </View>
                {t.description ? <Text style={s.body}>{t.description}</Text> : null}
                <Row label="Requester" value={t.requesterName ?? '—'} />
                <Row label="Email" value={t.requesterEmail ?? '—'} />
                <Row label="Phone" value={t.requesterPhone ?? '—'} />
                <Row label="Due" value={t.dueAt ? new Date(t.dueAt).toLocaleDateString() : 'No due date'} />
                <Row label="Assignee" value={t.assigneeName ?? 'Unassigned'} />
                {t.escalationReason ? <Text style={s.alert}>Escalation: {t.escalationReason}</Text> : null}
                {t.resolution ? <Text style={s.resolved}>Resolution: {t.resolution}</Text> : null}
              </Card>

              {caps.canSubmit || caps.canManage ? (
                <Card>
                  <Text style={s.section}>Workflow</Text>
                  <View style={{ gap: spacing.sm }}>
                    {can.moves.map((status) => (
                      <Button key={status} title={`Move to ${humanize(status).toLowerCase()}`} variant="secondary" loading={busy === status} disabled={!!busy}
                        onPress={() => void run(status, () => action.mutateAsync({ id, action: 'status', body: { status } }))} />
                    ))}
                    {can.resolve ? <Button title="Resolve" variant="secondary" disabled={!!busy} onPress={() => reason('Resolve ticket', 'How was this resolved? *', 'Resolve', 3, (resolution) => action.mutateAsync({ id, action: 'resolve', body: { resolution } }))} /> : null}
                    {can.escalate ? <Button title="Escalate" variant="secondary" disabled={!!busy} onPress={() => reason('Escalate ticket', 'Why is this being escalated? *', 'Escalate', 3, (why) => action.mutateAsync({ id, action: 'escalate', body: { reason: why } }))} /> : null}
                    {can.close ? <Button title="Close" variant="secondary" disabled={!!busy} onPress={() => reason('Close ticket', 'Closing note (optional)', 'Close ticket', 0, (text) => action.mutateAsync({ id, action: 'close', body: { note: text || undefined } }))} /> : null}
                    {can.reopen ? <Button title="Reopen" variant="secondary" disabled={!!busy} onPress={() => reason('Reopen ticket', 'Why is this being reopened? *', 'Reopen', 3, (why) => action.mutateAsync({ id, action: 'reopen', body: { reason: why } }))} /> : null}
                  </View>
                  {can.assign ? (
                    <View style={{ marginTop: spacing.md }}>
                      <Text style={s.label}>Assign to</Text>
                      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6, marginTop: 6 }} keyboardShouldPersistTaps="handled">
                        {[{ id: null as string | null, name: 'Unassigned' }, ...(assignees.data ?? [])].map((a) => (
                          <Pressable key={a.id ?? 'none'} disabled={!!busy} onPress={() => void run('ASSIGN', () => action.mutateAsync({ id, action: 'assign', body: { assigneeId: a.id } }))}
                            style={[s.chip, (t.assigneeId ?? null) === a.id && s.chipActive]} accessibilityRole="button" accessibilityState={{ selected: (t.assigneeId ?? null) === a.id }}>
                            <Text style={[s.chipText, (t.assigneeId ?? null) === a.id && s.chipTextActive]}>{a.name}</Text>
                          </Pressable>
                        ))}
                      </ScrollView>
                    </View>
                  ) : null}
                  {problem ? <Text style={s.alert} accessibilityRole="alert">{problem}</Text> : null}
                </Card>
              ) : <Text style={s.meta}>You can follow this ticket. Working on it needs the visa submission permission.</Text>}

              <Card>
                <Text style={s.section}>Notes and responses</Text>
                {can.note ? (
                  <View style={{ gap: spacing.sm, marginBottom: spacing.md }}>
                    <View style={{ flexDirection: 'row', gap: 6 }}>
                      {(['INTERNAL', 'PUBLIC'] as const).map((v) => (
                        <Pressable key={v} onPress={() => setVisibility(v)} style={[s.chip, visibility === v && s.chipActive]} accessibilityRole="radio" accessibilityState={{ selected: visibility === v }}>
                          <Text style={[s.chipText, visibility === v && s.chipTextActive]}>{v === 'INTERNAL' ? 'Internal note' : 'Public response'}</Text>
                        </Pressable>
                      ))}
                    </View>
                    <Text style={s.meta}>{visibility === 'INTERNAL' ? 'Internal notes stay with the team.' : t.requesterEmail ? `Public responses are emailed to ${t.requesterEmail}.` : 'This requester has no email address, so a public response is only saved here.'}</Text>
                    <TextInput testID="note-text" value={note} onChangeText={setNote} multiline maxLength={5000} style={s.input} accessibilityLabel="Note"
                      placeholder={visibility === 'INTERNAL' ? 'Context for the team…' : 'Reply to the requester…'} placeholderTextColor={colors.gray400} />
                    <Pressable testID="note-send" onPress={sendNote} disabled={!note.trim() || !!busy} style={[s.send, (!note.trim() || !!busy) && { opacity: 0.5 }]} accessibilityRole="button">
                      {busy === 'NOTE' ? <ActivityIndicator color={colors.white} size="small" /> : <Text style={s.sendText}>{visibility === 'INTERNAL' ? 'Add note' : 'Send response'}</Text>}
                    </Pressable>
                  </View>
                ) : t.status === 'CLOSED' ? <Text style={s.meta}>The ticket is closed; reopen it to add notes.</Text> : null}
                {(t.notes ?? []).length === 0 ? <Text style={s.meta}>No notes yet.</Text> : (t.notes as any[]).map((n) => (
                  <View key={n.id} style={[s.note, n.visibility === 'INTERNAL' && s.noteInternal]}>
                    <Text style={s.meta}>{n.visibility === 'INTERNAL' ? 'Internal' : 'Public'} · {n.authorName ?? 'System'} · {when(n.createdAt)}</Text>
                    <Text style={s.body}>{n.body}</Text>
                  </View>
                ))}
              </Card>

              <Card>
                <Text style={s.section}>Timeline</Text>
                {(t.events ?? []).length === 0 ? <Text style={s.meta}>Nothing recorded yet.</Text> : (t.events as any[]).map((e) => (
                  <View key={e.id} style={{ paddingVertical: 6 }}>
                    <Text style={s.body}>{e.message}</Text>
                    <Text style={s.meta}>{humanize(e.type)} · {when(e.createdAt)}</Text>
                  </View>
                ))}
              </Card>
            </>
          ) : null}
        {prompt ? <ReasonSheet prompt={prompt} onClose={() => setPrompt(null)} describeError={(e) => describeApiError(e).message} /> : null}
      </FormScroll>
    </FormScreen>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <View style={s.row}>
      <Text style={s.rowLabel}>{label}</Text>
      <Text style={s.value} numberOfLines={2}>{value}</Text>
    </View>
  );
}

const s = StyleSheet.create({
  ref: { fontSize: fontSize.xs, color: colors.gray500 },
  title: { fontSize: fontSize.lg, fontWeight: '700', color: colors.gray900, marginTop: 2 },
  badges: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: spacing.sm, marginBottom: spacing.sm },
  section: { fontSize: fontSize.base, fontWeight: '700', color: colors.gray800, marginBottom: spacing.sm },
  body: { fontSize: fontSize.sm, color: colors.gray700, lineHeight: 20, marginTop: 2 },
  meta: { fontSize: fontSize.xs, color: colors.gray500, lineHeight: 17 },
  label: { fontSize: 11, fontWeight: '700', color: colors.gray600, textTransform: 'uppercase', letterSpacing: 0.5 },
  row: { flexDirection: 'row', justifyContent: 'space-between', paddingVertical: 8, borderBottomWidth: 1, borderBottomColor: colors.gray100, gap: spacing.md },
  rowLabel: { fontSize: fontSize.sm, color: colors.gray500 },
  value: { fontSize: fontSize.sm, color: colors.gray800, fontWeight: '600', flexShrink: 1, textAlign: 'right' },
  alert: { fontSize: fontSize.xs, color: colors.red600, backgroundColor: colors.red50, borderRadius: radius.md, padding: spacing.sm, marginTop: spacing.sm, lineHeight: 18 },
  resolved: { fontSize: fontSize.xs, color: colors.green700, backgroundColor: colors.green50, borderRadius: radius.md, padding: spacing.sm, marginTop: spacing.sm, lineHeight: 18 },
  chip: { paddingHorizontal: 10, paddingVertical: 8, borderRadius: radius.full, backgroundColor: colors.white, borderWidth: 1, borderColor: colors.gray200 },
  chipActive: { backgroundColor: colors.brand50, borderColor: colors.brand500 },
  chipText: { fontSize: fontSize.xs, color: colors.gray600, fontWeight: '600' },
  chipTextActive: { color: colors.brand700 },
  input: { backgroundColor: colors.gray50, borderRadius: radius.lg, borderWidth: 1, borderColor: colors.gray200, paddingHorizontal: spacing.md, paddingVertical: 10, fontSize: fontSize.sm, color: colors.gray900, minHeight: 80, textAlignVertical: 'top' },
  send: { backgroundColor: colors.brand500, borderRadius: radius.lg, paddingVertical: 10, alignItems: 'center' },
  sendText: { color: colors.white, fontWeight: '700', fontSize: fontSize.sm },
  note: { paddingVertical: spacing.sm, paddingHorizontal: spacing.sm, borderRadius: radius.md, marginTop: 6, borderWidth: 1, borderColor: colors.gray100 },
  noteInternal: { backgroundColor: colors.yellow50, borderColor: colors.yellow50 },
});
