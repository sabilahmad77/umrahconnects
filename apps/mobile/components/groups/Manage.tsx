import { type ReactNode, useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import * as WebBrowser from 'expo-web-browser';
import { useRouter } from 'expo-router';
import { FileText, NotebookPen, ShieldAlert, UsersRound } from 'lucide-react-native';
import { alertFailure, confirmAction, SectionHead, SmallButton } from '@/components/Actions';
import { EditNotice } from '@/components/EditNotice';
import { ChipPicker, Field, FormSheet, type ReasonPrompt, ReasonSheet } from '@/components/Forms';
import { ErrorState, ListState } from '@/components/States';
import { Text } from '@/components/Type';
import { Card, StatusBadge } from '@/components/UI';
import { useApiAction, useApiGet } from '@/hooks/use-api';
import { useEditForm } from '@/hooks/use-edit-form';
import { describeApiError } from '@/lib/api';
import { useAuthStore } from '@/lib/auth-store';
import { canOpen } from '@/lib/pure/access';
import { dayField, showDay, showMoment, typedDay } from '@/lib/pure/dates';
import { humanize } from '@/lib/pure/documents';
import { countLabel } from '@/lib/pure/lists';
import { colors, font, fontSize, spacing } from '@/lib/theme';

/** The organization's tools for one trip group. Reads need crm:pilgrim:read; `canUpdate` is the server's answer. */
type Props = { groupId: string; canUpdate: boolean };

const NOTE_CATEGORIES = ['GENERAL', 'PLANNING', 'ITINERARY', 'CHECKLIST', 'TRANSPORT', 'HOTEL'];
const INCIDENT_TYPES = ['MEDICAL', 'LOST', 'DELAY', 'COMPLAINT', 'OTHER'];
const SEVERITIES = ['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'];
const SEVERITY_TONE: Record<string, 'gray' | 'yellow' | 'red'> = { LOW: 'gray', MEDIUM: 'yellow', HIGH: 'red', CRITICAL: 'red' };
const VISIBILITY = ['PRIVATE', 'UNLISTED', 'PUBLIC'];
const VISIBILITY_HINT: Record<string, string> = {
  PRIVATE: 'Invited members only.', UNLISTED: 'Anyone with the link can join.', PUBLIC: 'Listed for everyone and open to join.',
};
export const GROUP_STATUSES = ['PLANNING', 'CONFIRMED', 'ACTIVE', 'IN_KSA', 'RETURNING', 'COMPLETED', 'CANCELLED'];
export const groupStatusLabel = (status: string) => (status === 'IN_KSA' ? 'In Saudi Arabia' : humanize(status));

export function GroupMembers({ groupId, canUpdate }: Props) {
  const members = useApiGet<any[]>(`/groups/${groupId}/members`);
  const invites = useApiGet<any[]>(`/groups/${groupId}/invites`);
  const write = useApiAction('get', 'groups');
  const [inviting, setInviting] = useState(false);
  const nameOf = (m: any) => [m.user?.firstName, m.user?.lastName].filter(Boolean).join(' ') || 'Member';

  const remove = (m: any) => confirmAction(`Remove ${nameOf(m)} from this group?`, undefined, 'Remove', () =>
    write.mutate({ method: 'delete', path: `/groups/${groupId}/members/${m.userId}` }, { onError: alertFailure('Could not remove the member') }));
  const withdraw = (id: string) => write.mutate({ path: `/groups/invites/${id}/revoke` }, { onError: alertFailure('Could not withdraw the invitation') });

  return (
    <View style={{ gap: spacing.md }}>
      <SectionHead title="Members">{canUpdate ? <SmallButton title="Invite" onPress={() => setInviting(true)} /> : null}</SectionHead>
      {members.data?.length ? members.data.map((m) => (
        <Item key={m.id} title={nameOf(m)} meta={m.user?.email} badge={<StatusBadge label={humanize(m.role)} />}>
          {canUpdate ? <SmallButton title="Remove" label={`Remove ${nameOf(m)}`} tone="danger" onPress={() => remove(m)} disabled={write.isPending} /> : null}
        </Item>
      )) : <ListState query={members} empty={{ icon: <UsersRound color={colors.gray300} size={40} />, title: 'No members yet', subtitle: canUpdate ? 'Invite travelers by email.' : undefined }} />}

      {invites.isError ? <ErrorState error={invites.error} onRetry={() => void invites.refetch()} compact /> : null}
      {invites.data?.length ? <SectionHead title="Invitations" /> : null}
      {(invites.data ?? []).map((invite) => (
        <Item key={invite.id} title={invite.inviteeEmail ?? 'Organization member'} meta={`Sent ${showDay(invite.createdAt) ?? '—'}`}
          badge={<StatusBadge label={humanize(invite.status)} tone={invite.status === 'ACCEPTED' ? 'green' : invite.status === 'PENDING' ? 'yellow' : 'gray'} />}>
          {canUpdate && invite.status === 'PENDING' ? <SmallButton title="Withdraw" tone="quiet" onPress={() => withdraw(invite.id)} disabled={write.isPending} /> : null}
        </Item>
      ))}
      {inviting ? <InviteSheet groupId={groupId} onClose={() => setInviting(false)} /> : null}
    </View>
  );
}

function InviteSheet({ groupId, onClose }: { groupId: string; onClose: () => void }) {
  const invite = useApiAction<{ notified?: boolean }>('get');
  const [email, setEmail] = useState('');
  const [message, setMessage] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  const submit = () => {
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) return setError('Enter a valid email address.');
    setError(null);
    setDone(null);
    invite.mutate({ path: `/groups/${groupId}/invites`, body: { inviteeEmail: email.trim(), message: message.trim() || undefined } }, {
      onSuccess: (result) => {
        setDone(result?.notified ? `${email.trim()} was invited and will see it in Umrah Connect.` : `Saved. No account uses ${email.trim()} yet, so it waits until they sign up with it.`);
        setEmail('');
      },
      onError: (e) => setError(describeApiError(e).message),
    });
  };

  return (
    <FormSheet title="Invite to the group" cta="Invite" busy={invite.isPending} error={error} onClose={onClose} onSubmit={submit}>
      {done ? <Text style={s.done} accessibilityLiveRegion="polite">{done}</Text> : null}
      <Text style={s.meta}>The invitation appears in Umrah Connect for the account with this email, and is emailed if that address is confirmed. Someone without an account gets no email.</Text>
      <Field label="Email" value={email} onChangeText={setEmail} placeholder="traveler@example.com" keyboardType="email-address" autoCapitalize="none" autoCorrect={false} />
      <Field label="Message (optional)" value={message} onChangeText={setMessage} multiline maxLength={2000} />
    </FormSheet>
  );
}

export function GroupNotes({ groupId, canUpdate }: Props) {
  const notes = useApiGet<any[]>(`/groups/${groupId}/notes`);
  const write = useApiAction('get');
  const [editing, setEditing] = useState<any | null>(null);
  const failed = alertFailure('Could not save the note');
  return (
    <View style={{ gap: spacing.md }}>
      <SectionHead title="Planning notes">{canUpdate ? <SmallButton title="Add note" onPress={() => setEditing({})} /> : null}</SectionHead>
      {notes.data?.length ? notes.data.map((n) => (
        <Item key={n.id} title={n.title} meta={humanize(n.category)} body={n.body} badge={n.pinned ? <StatusBadge label="Pinned" tone="yellow" /> : null}>
          {canUpdate ? (
            <>
              <SmallButton title={n.pinned ? 'Unpin' : 'Pin'} tone="quiet" onPress={() => write.mutate({ method: 'put', path: `/groups/notes/${n.id}`, body: { pinned: !n.pinned } }, { onError: failed })} disabled={write.isPending} />
              <SmallButton title="Edit" tone="quiet" onPress={() => setEditing(n)} />
              <SmallButton title="Delete" tone="danger" disabled={write.isPending} onPress={() => confirmAction('Delete this note?', n.title, 'Delete', () =>
                write.mutate({ method: 'delete', path: `/groups/notes/${n.id}` }, { onError: alertFailure('Could not delete the note') }))} />
            </>
          ) : null}
        </Item>
      )) : <ListState query={notes} empty={{ icon: <NotebookPen color={colors.gray300} size={40} />, title: 'No notes yet' }} />}
      {editing ? <NoteSheet groupId={groupId} note={editing} onClose={() => setEditing(null)} /> : null}
    </View>
  );
}

function NoteSheet({ groupId, note, onClose }: { groupId: string; note: any; onClose: () => void }) {
  const save = useApiAction('get');
  const [title, setTitle] = useState(note.title ?? '');
  const [body, setBody] = useState(note.body ?? '');
  const [category, setCategory] = useState(note.category ?? 'PLANNING');
  const [error, setError] = useState<string | null>(null);
  const submit = () => {
    if (!title.trim()) return setError('Enter a title.');
    setError(null);
    save.mutate(
      { method: note.id ? 'put' : 'post', path: note.id ? `/groups/notes/${note.id}` : `/groups/${groupId}/notes`, body: { title: title.trim(), body: body.trim(), category } },
      { onSuccess: onClose, onError: (e) => setError(describeApiError(e).message) },
    );
  };
  return (
    <FormSheet title={note.id ? 'Edit note' : 'New note'} cta="Save" busy={save.isPending} error={error} onClose={onClose} onSubmit={submit}>
      <Field label="Title" value={title} onChangeText={setTitle} maxLength={200} />
      <ChipPicker label="Category" options={NOTE_CATEGORIES} value={category} onChange={setCategory} format={humanize} />
      <Field label="Details" value={body} onChangeText={setBody} multiline maxLength={20000} />
    </FormSheet>
  );
}

export function GroupDocuments({ groupId, canUpdate }: Props) {
  const documents = useApiGet<any[]>(`/groups/${groupId}/documents`);
  const write = useApiAction('get');
  const [adding, setAdding] = useState(false);
  // Shared links only, as on the website; anything but http(s) is not opened.
  const open = (url: string) => { if (/^https?:\/\//i.test(url)) void WebBrowser.openBrowserAsync(url).catch(() => undefined); };
  return (
    <View style={{ gap: spacing.md }}>
      <SectionHead title="Shared documents">{canUpdate ? <SmallButton title="Add link" onPress={() => setAdding(true)} /> : null}</SectionHead>
      {documents.data?.length ? documents.data.map((d) => (
        <Item key={d.id} title={d.name} meta={`Added ${showDay(d.createdAt) ?? '—'}`} body={d.description}>
          <SmallButton title="Open" label={`Open ${d.name}`} onPress={() => open(d.url)} />
          {canUpdate ? <SmallButton title="Delete" tone="danger" disabled={write.isPending} onPress={() => confirmAction('Delete this link?', d.name, 'Delete', () =>
            write.mutate({ method: 'delete', path: `/groups/documents/${d.id}` }, { onError: alertFailure('Could not delete the link') }))} /> : null}
        </Item>
      )) : <ListState query={documents} empty={{ icon: <FileText color={colors.gray300} size={40} />, title: 'No documents yet' }} />}
      {adding ? <DocumentSheet groupId={groupId} onClose={() => setAdding(false)} /> : null}
    </View>
  );
}

function DocumentSheet({ groupId, onClose }: { groupId: string; onClose: () => void }) {
  const add = useApiAction('get');
  const [name, setName] = useState('');
  const [url, setUrl] = useState('');
  const [description, setDescription] = useState('');
  const [error, setError] = useState<string | null>(null);
  const submit = () => {
    if (!name.trim() || !/^https?:\/\/\S+$/i.test(url.trim())) return setError('Enter a name and a link that starts with https://');
    setError(null);
    add.mutate({ path: `/groups/${groupId}/documents`, body: { name: name.trim(), url: url.trim(), description: description.trim() || undefined } },
      { onSuccess: onClose, onError: (e) => setError(describeApiError(e).message) });
  };
  return (
    <FormSheet title="Add a document link" cta="Add" busy={add.isPending} error={error} onClose={onClose} onSubmit={submit}>
      <Field label="Name" value={name} onChangeText={setName} maxLength={255} placeholder="Flight list" />
      <Field label="Link" value={url} onChangeText={setUrl} placeholder="https://" keyboardType="url" autoCapitalize="none" autoCorrect={false} maxLength={2048} />
      <Field label="Description (optional)" value={description} onChangeText={setDescription} multiline maxLength={2000} />
    </FormSheet>
  );
}

export function GroupIncidents({ groupId, canUpdate }: Props) {
  const incidents = useApiGet<any[]>(`/groups/${groupId}/incidents`);
  const resolve = useApiAction('get');
  const [reporting, setReporting] = useState(false);
  const [prompt, setPrompt] = useState<ReasonPrompt | null>(null);
  const askResolution = (id: string) => setPrompt({
    title: 'Resolve incident', label: 'What was done?', cta: 'Resolve', minLength: 1,
    onSubmit: (resolution) => resolve.mutateAsync({ method: 'put', path: `/groups/${groupId}/incidents/${id}`, body: { resolution, resolvedAt: new Date().toISOString() } }),
  });
  return (
    <View style={{ gap: spacing.md }}>
      <SectionHead title="Incidents">{canUpdate ? <SmallButton title="Report" label="Report an incident" onPress={() => setReporting(true)} /> : null}</SectionHead>
      {incidents.data?.length ? incidents.data.map((i) => (
        <Item key={i.id} title={humanize(i.type)} meta={[showMoment(i.occurredAt ?? i.createdAt), i.location].filter(Boolean).join(' · ')}
          body={i.resolution ? `${i.description}\n\nResolved: ${i.resolution}` : i.description}
          badge={i.resolvedAt ? <StatusBadge label="Resolved" tone="green" /> : <StatusBadge label={humanize(i.severity)} tone={SEVERITY_TONE[i.severity] ?? 'gray'} />}>
          {canUpdate && !i.resolvedAt ? <SmallButton title="Resolve" onPress={() => askResolution(i.id)} /> : null}
        </Item>
      )) : <ListState query={incidents} empty={{ icon: <ShieldAlert color={colors.gray300} size={40} />, title: 'No incidents reported' }} />}
      {reporting ? <IncidentSheet groupId={groupId} onClose={() => setReporting(false)} /> : null}
      {prompt ? <ReasonSheet prompt={prompt} onClose={() => setPrompt(null)} describeError={(e) => describeApiError(e).message} /> : null}
    </View>
  );
}

function IncidentSheet({ groupId, onClose }: { groupId: string; onClose: () => void }) {
  const report = useApiAction('get');
  const [type, setType] = useState('MEDICAL');
  const [severity, setSeverity] = useState('MEDIUM');
  const [description, setDescription] = useState('');
  const [location, setLocation] = useState('');
  const [error, setError] = useState<string | null>(null);
  const submit = () => {
    if (!description.trim()) return setError('Describe what happened.');
    setError(null);
    report.mutate({ path: `/groups/${groupId}/incidents`, body: { type, severity, description: description.trim(), location: location.trim() || undefined } },
      { onSuccess: onClose, onError: (e) => setError(describeApiError(e).message) });
  };
  return (
    <FormSheet title="Report an incident" cta="Report" busy={report.isPending} error={error} onClose={onClose} onSubmit={submit}>
      <ChipPicker label="Type" options={INCIDENT_TYPES} value={type} onChange={setType} format={humanize} />
      <ChipPicker label="Severity" options={SEVERITIES} value={severity} onChange={setSeverity} format={humanize} />
      <Field label="What happened" value={description} onChangeText={setDescription} multiline maxLength={5000} />
      <Field label="Place (optional)" value={location} onChangeText={setLocation} maxLength={500} />
    </FormSheet>
  );
}

export function GroupRelated({ groupId }: { groupId: string }) {
  const router = useRouter();
  const profile = useAuthStore((st) => st.profile);
  const related = useApiGet<{ bookings?: any[]; transportAssignments?: any[] }>(`/groups/${groupId}/related`);
  if (!related.data) return <ListState query={related} empty={{ title: 'Nothing linked yet' }} />;
  const bookings = related.data.bookings ?? [];
  const trips = related.data.transportAssignments ?? [];
  const openBooking = canOpen(profile, 'bookings');
  return (
    <View style={{ gap: spacing.md }}>
      <SectionHead title="Bookings" />
      {bookings.length === 0 ? <Text style={s.meta}>No bookings linked to this group yet.</Text> : bookings.map((b) => (
        <Pressable key={b.id} disabled={!openBooking} onPress={() => router.push({ pathname: '/booking/[id]', params: { id: b.id } } as any)} accessibilityLabel={`${b.bookingRef ?? 'Booking'}, ${humanize(b.status)}`} accessibilityRole={openBooking ? 'button' : undefined}>
          <Item title={b.bookingRef ?? 'Booking'} meta={b.package?.name ?? 'No package'} badge={<StatusBadge label={humanize(b.status)} />} />
        </Pressable>
      ))}
      <SectionHead title="Transport" />
      {trips.length === 0 ? <Text style={s.meta}>No trips linked to this group yet.</Text> : trips.map((t) => (
        <Item key={t.id} title={t.route?.name ?? 'Trip'} meta={[t.vehicle?.plateNumber, showMoment(t.scheduledAt)].filter(Boolean).join(' · ')} badge={<StatusBadge label={humanize(t.status)} />} />
      ))}
    </View>
  );
}

const groupDraft = (g: any) => ({
  name: g.name ?? '', description: g.description ?? '', visibility: g.visibility ?? 'PRIVATE', status: g.status ?? 'PLANNING', capacity: String(g.capacity ?? ''),
  briefing: g.briefingNotes ?? '', from: dayField(g.departureDate), to: dayField(g.returnDate),
});
const GROUP_LABELS = { visibility: 'Who can join', briefing: 'Briefing notes', from: 'Departure', to: 'Return' };

export function GroupEditSheet({ group: opened, onClose }: { group: any; onClose: () => void }) {
  const save = useApiAction('get', 'groups');
  const { d, setD, item: group, version, error, setError, fail, notice } = useEditForm(opened, groupDraft, `/groups/${opened.id}`);
  const set = (key: keyof typeof d) => (value: string) => setD((x) => ({ ...x, [key]: value }));
  const taken = Number(group.enrolledCount) || 0;

  const submit = () => {
    const places = Number(d.capacity);
    const departureDate = typedDay(d.from);
    const returnDate = typedDay(d.to);
    if (!d.name.trim()) return setError('Enter the group name.');
    if (!Number.isInteger(places) || places < 1 || places > 10000) return setError('Enter the capacity as a whole number from 1 to 10000.');
    if (departureDate === null || returnDate === null) return setError('Enter dates as YYYY-MM-DD.');
    if (departureDate && returnDate && returnDate < departureDate) return setError('The return date is before the departure date.');
    setError(null);
    save.mutate(
      { method: 'put', path: `/groups/${group.id}`, body: { name: d.name.trim(), description: d.description.trim(), visibility: d.visibility, status: d.status, capacity: places, briefingNotes: d.briefing.trim(), departureDate, returnDate, rowVersion: version } },
      { onSuccess: onClose, onError: (e) => fail(e) },
    );
  };

  return (
    <FormSheet title="Edit group" cta="Save" busy={save.isPending} error={error} onClose={onClose} onSubmit={submit}
      notice={<EditNotice notice={notice} noun="group" labels={GROUP_LABELS} describe={{ visibility: humanize, status: groupStatusLabel }} />}>
      <Field label="Name" value={d.name} onChangeText={set('name')} maxLength={200} />
      <Field label="Description" value={d.description} onChangeText={set('description')} multiline />
      <ChipPicker label="Status" options={GROUP_STATUSES} value={d.status} onChange={set('status')} format={groupStatusLabel} />
      <ChipPicker label="Who can join" options={VISIBILITY} value={d.visibility} onChange={set('visibility')} format={humanize} />
      <Text style={s.meta}>{VISIBILITY_HINT[d.visibility]}</Text>
      <Field label="Capacity" value={d.capacity} onChangeText={set('capacity')} keyboardType="number-pad" />
      {taken ? <Text style={s.meta}>{countLabel(taken, 'place')} already taken.</Text> : null}
      <Field label="Departure" value={d.from} onChangeText={set('from')} placeholder="YYYY-MM-DD" keyboardType="numbers-and-punctuation" />
      <Field label="Return" value={d.to} onChangeText={set('to')} placeholder="YYYY-MM-DD" keyboardType="numbers-and-punctuation" />
      <Field label="Briefing notes" value={d.briefing} onChangeText={set('briefing')} multiline />
    </FormSheet>
  );
}

function Item({ title, meta, body, badge, children }: { title: string; meta?: string | null; body?: string | null; badge?: ReactNode; children?: ReactNode }) {
  return (
    <Card style={{ gap: spacing.xs }}>
      <View style={s.head}>
        <View style={{ flex: 1 }}>
          <Text style={s.title}>{title}</Text>
          {meta ? <Text style={s.meta}>{meta}</Text> : null}
        </View>
        {badge}
      </View>
      {body ? <Text style={s.body}>{body}</Text> : null}
      {children ? <View style={s.actions}>{children}</View> : null}
    </Card>
  );
}

const s = StyleSheet.create({
  head: { flexDirection: 'row', alignItems: 'flex-start', gap: spacing.sm },
  title: { fontSize: fontSize.sm, fontFamily: font.headingSemi, color: colors.gray900 },
  meta: { fontSize: fontSize.xs, color: colors.gray500, marginTop: 1, lineHeight: 16 },
  body: { fontSize: fontSize.sm, color: colors.gray700, lineHeight: 20 },
  actions: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'flex-end', gap: spacing.sm, marginTop: spacing.xs },
  done: { fontSize: fontSize.sm, color: colors.green700, backgroundColor: colors.green50, padding: spacing.md, borderRadius: 12, lineHeight: 20 },
});
