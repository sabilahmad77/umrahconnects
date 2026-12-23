import { useState } from 'react';
import { RefreshControl, View } from 'react-native';
import { Stack, useLocalSearchParams, useRouter } from 'expo-router';
import { useQueryClient } from '@tanstack/react-query';
import { alertFailure, confirmAction, DetailRow, SmallButton, TabChips } from '@/components/Actions';
import { GroupDiscussion } from '@/components/groups/Discussion';
import { GroupDocuments, GroupEditSheet, GroupIncidents, GroupMembers, GroupNotes, GroupRelated, groupStatusLabel } from '@/components/groups/Manage';
import { GroupPolls } from '@/components/groups/Polls';
import { FormScreen, FormScroll } from '@/components/Keyboard';
import { ModerationSheet, type ModerationTarget } from '@/components/Moderation';
import { ErrorState, RequireModule, useRefresh } from '@/components/States';
import { Text } from '@/components/Type';
import { Card, Skeleton, StatusBadge } from '@/components/UI';
import { useApiAction, useApiGet } from '@/hooks/use-api';
import { dayRange } from '@/lib/pure/dates';
import { humanize } from '@/lib/pure/documents';
import { groupView } from '@/lib/pure/groups';
import { colors, font, fontSize, page, radius, spacing } from '@/lib/theme';

type Tab = 'discussion' | 'polls' | 'members' | 'notes' | 'documents' | 'incidents' | 'related';
const MEMBER_TABS: { key: Tab; label: string }[] = [{ key: 'discussion', label: 'Discussion' }, { key: 'polls', label: 'Polls' }];
const STAFF_TABS: { key: Tab; label: string }[] = [
  ...MEMBER_TABS,
  { key: 'members', label: 'Members' }, { key: 'notes', label: 'Planning' }, { key: 'documents', label: 'Documents' },
  { key: 'incidents', label: 'Incidents' }, { key: 'related', label: 'Bookings & transport' },
];

export default function GroupRoute() {
  return <RequireModule module="myGroups"><GroupScreen /></RequireModule>;
}

/** One trip group, for its members and for the organization that runs it. The server decides which view it sends. */
function GroupScreen() {
  const { id: rawId } = useLocalSearchParams<{ id: string }>();
  const id = typeof rawId === 'string' ? rawId : '';
  const router = useRouter();
  const qc = useQueryClient();
  const group = useApiGet<any>(`/groups/${id}`, undefined, !!id);
  const act = useApiAction('get', 'groups', 'group');
  const [tab, setTab] = useState<Tab>('discussion');
  const [editing, setEditing] = useState(false);
  const [report, setReport] = useState<ModerationTarget | null>(null);
  // Pulling down re-reads the group and whichever section is open.
  const { refreshing, onRefresh } = useRefresh({ refetch: () => Promise.all([qc.refetchQueries({ queryKey: ['get'], type: 'active' }), qc.refetchQueries({ queryKey: ['group', id], type: 'active' })]) });

  const g = group.data;
  const view = groupView(g);

  const join = () => act.mutate({ path: `/groups/${id}/join` }, { onError: alertFailure('Could not join') });
  const answer = (accept: boolean) => act.mutate({ path: `/groups/invites/${view.inviteId}/respond`, body: { accept } }, { onSuccess: () => { if (!accept) router.back(); }, onError: alertFailure('Could not answer the invitation') });
  const leave = () => confirmAction(`Leave ${g?.name}?`, 'You will no longer see its discussion.', 'Leave', () =>
    act.mutate({ path: `/groups/${id}/leave` }, { onSuccess: () => router.back(), onError: alertFailure('Could not leave') }));
  const remove = () => confirmAction('Delete this group?', 'Its members, posts, polls, notes and document links are deleted for everyone.', 'Delete group', () =>
    act.mutate({ method: 'delete', path: `/groups/${id}` }, { onSuccess: () => router.back(), onError: alertFailure('Could not delete the group') }));

  return (
    <FormScreen>
      <Stack.Screen options={{ title: g?.name ?? 'Group' }} />
      <FormScroll
        style={{ backgroundColor: colors.gray50 }}
        contentContainerStyle={{ ...page, padding: spacing.lg, gap: spacing.md, paddingBottom: 60 }}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} />}
      >
        {group.isLoading ? <Skeleton h={180} style={{ borderRadius: radius.xl }} />
          : !g ? <ErrorState error={group.error} onRetry={() => void group.refetch()} />
          : (
            <>
              <Card style={{ gap: spacing.xs }}>
                <View style={{ flexDirection: 'row', gap: spacing.sm, alignItems: 'flex-start' }}>
                  <Text style={{ flex: 1, fontSize: fontSize.lg, fontFamily: font.heading, color: colors.gray900 }}>{g.name}</Text>
                  {g.status ? <StatusBadge label={groupStatusLabel(g.status)} tone={g.status === 'CANCELLED' ? 'red' : 'brand'} /> : null}
                </View>
                {g.description ? <Text style={{ fontSize: fontSize.sm, color: colors.gray700, lineHeight: 20 }}>{g.description}</Text> : null}
                <DetailRow label="Dates" value={dayRange(g.departureDate, g.returnDate) || 'To be confirmed'} />
                <DetailRow label="Travelers" value={g.capacity ? `${g.enrolledCount ?? 0} of ${g.capacity}` : g.enrolledCount} />
                <DetailRow label="Who can join" value={humanize(g.visibility)} />
                {view.role ? <DetailRow label="Your role" value={humanize(view.role)} /> : null}
                {view.staff && g.briefingNotes ? <DetailRow label="Briefing" value={g.briefingNotes} /> : null}
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'flex-end', gap: spacing.sm, marginTop: spacing.sm }}>
                  {view.inviteId ? (
                    <>
                      <SmallButton title="Decline" tone="quiet" onPress={() => answer(false)} disabled={act.isPending} />
                      <SmallButton title="Accept invitation" onPress={() => answer(true)} disabled={act.isPending} />
                    </>
                  ) : view.canJoin ? <SmallButton title="Join group" onPress={join} busy={act.isPending} /> : null}
                  {view.canLeave ? <SmallButton title="Leave" tone="quiet" onPress={leave} disabled={act.isPending} /> : null}
                  {view.canUpdate ? (
                    <>
                      <SmallButton title="Edit" tone="quiet" onPress={() => setEditing(true)} />
                      <SmallButton title="Delete" tone="danger" onPress={remove} disabled={act.isPending} />
                    </>
                  ) : null}
                </View>
              </Card>

              {view.canRead ? (
                <>
                  <TabChips tabs={view.staff ? STAFF_TABS : MEMBER_TABS} value={tab} onChange={setTab} />
                  {tab === 'discussion' ? <GroupDiscussion groupId={id} canPost={view.canPost} canPin={view.canUpdate} onReport={setReport} /> : null}
                  {tab === 'polls' ? <GroupPolls groupId={id} canCreate={view.canUpdate} /> : null}
                  {tab === 'members' ? <GroupMembers groupId={id} canUpdate={view.canUpdate} /> : null}
                  {tab === 'notes' ? <GroupNotes groupId={id} canUpdate={view.canUpdate} /> : null}
                  {tab === 'documents' ? <GroupDocuments groupId={id} canUpdate={view.canUpdate} /> : null}
                  {tab === 'incidents' ? <GroupIncidents groupId={id} canUpdate={view.canUpdate} /> : null}
                  {tab === 'related' ? <GroupRelated groupId={id} /> : null}
                </>
              ) : <Text style={{ fontSize: fontSize.sm, color: colors.gray500, textAlign: 'center' }}>Join the group to see its discussion and polls.</Text>}
            </>
          )}
      </FormScroll>
      {editing && g ? <GroupEditSheet group={g} onClose={() => setEditing(false)} /> : null}
      <ModerationSheet target={report} onClose={() => setReport(null)} />
    </FormScreen>
  );
}
