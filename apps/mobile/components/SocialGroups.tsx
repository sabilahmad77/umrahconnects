import { type ReactNode, useState } from 'react';
import { Alert, FlatList, Pressable, RefreshControl, StyleSheet, View } from 'react-native';
import { useRouter } from 'expo-router';
import { CalendarDays, UsersRound } from 'lucide-react-native';
import { SmallButton } from '@/components/Actions';
import { PagedFooter, SearchField, useDebounced } from '@/components/ListControls';
import { ErrorState, ListState, useRefresh } from '@/components/States';
import { Text } from '@/components/Type';
import { useGroupInvites, useGroupMembership, useMyGroups, usePagedList, useRespondToInvite } from '@/hooks/use-api';
import { describeApiError } from '@/lib/api';
import { dayRange } from '@/lib/pure/dates';
import { humanize } from '@/lib/pure/documents';
import { countLabel, searchParam } from '@/lib/pure/lists';
import { colors, font, fontSize, page, radius, spacing } from '@/lib/theme';

interface Group {
  id: string;
  name: string;
  description?: string | null;
  tripType?: string | null;
  departureDate?: string | null;
  returnDate?: string | null;
  capacity?: number | null;
  enrolledCount?: number | null;
  membership?: { role?: string } | null;
}
interface Invite { id: string; message?: string | null; group?: Group | null }

/** The Social "Groups" tab: invitations, the person's own groups, and public groups to join. */
export function SocialGroups() {
  const [search, setSearch] = useState('');
  const query = searchParam(useDebounced(search));
  const invites = useGroupInvites();
  const mine = useMyGroups();
  const open = usePagedList<Group>(['groups', 'public'], '/groups/public', { search: query }, { limit: 20 });
  const membership = useGroupMembership();
  const respond = useRespondToInvite();
  const { refreshing, onRefresh } = useRefresh(invites, mine, open);
  const busy = membership.isPending || respond.isPending;

  const myGroups: Group[] = mine.data ?? [];
  const inviteList: Invite[] = invites.data ?? [];
  const joined = new Set(myGroups.map((g) => g.id));

  const failed = (title: string) => (e: unknown) => Alert.alert(title, describeApiError(e).message);
  const join = (g: Group) => membership.mutate({ groupId: g.id, action: 'join' }, { onError: failed('Could not join') });
  const leave = (g: Group) => Alert.alert(`Leave ${g.name}?`, undefined, [
    { text: 'Cancel', style: 'cancel' },
    { text: 'Leave', style: 'destructive', onPress: () => membership.mutate({ groupId: g.id, action: 'leave' }, { onError: failed('Could not leave') }) },
  ]);
  const answer = (invite: Invite, accept: boolean) =>
    respond.mutate({ inviteId: invite.id, accept }, { onError: failed('Could not answer the invitation') });

  return (
    <FlatList
      contentContainerStyle={{ ...page, padding: spacing.lg, paddingBottom: 60, gap: spacing.md }}
      data={open.items}
      keyExtractor={(g) => g.id}
      keyboardShouldPersistTaps="handled"
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} />}
      ListHeaderComponent={
        <View style={{ gap: spacing.md }}>
          {invites.isError ? <ErrorState error={invites.error} onRetry={() => void invites.refetch()} compact /> : null}
          {inviteList.length ? <Text style={s.section}>Invitations</Text> : null}
          {inviteList.map((invite) => (
            <GroupCard key={invite.id} group={invite.group} note={invite.message}>
              <SmallButton title="Decline" label={`Decline ${invite.group?.name ?? 'invitation'}`} onPress={() => answer(invite, false)} disabled={busy} tone="quiet" />
              <SmallButton title="Accept" label={`Accept ${invite.group?.name ?? 'invitation'}`} onPress={() => answer(invite, true)} disabled={busy} />
            </GroupCard>
          ))}

          <Text style={s.section}>Your groups</Text>
          {mine.isError ? <ErrorState error={mine.error} onRetry={() => void mine.refetch()} compact />
            : myGroups.length === 0 && !mine.isLoading ? <Text style={s.meta}>You have not joined a group yet.</Text> : null}
          {myGroups.map((g) => (
            <GroupCard key={g.id} group={g} role={g.membership?.role}>
              {g.membership?.role === 'OWNER' ? null : <SmallButton title="Leave" label={`Leave ${g.name}`} onPress={() => leave(g)} disabled={busy} tone="quiet" />}
            </GroupCard>
          ))}

          <Text style={s.section}>Public groups</Text>
          <SearchField value={search} onChangeText={setSearch} placeholder="Search groups by name" />
        </View>
      }
      renderItem={({ item }) => {
        const full = !!item.capacity && (item.enrolledCount ?? 0) >= item.capacity;
        return (
          <GroupCard group={item}>
            {joined.has(item.id) ? <Text style={s.meta}>Joined</Text>
              : full ? <Text style={s.meta}>Full</Text>
              : <SmallButton title="Join" label={`Join ${item.name}`} onPress={() => join(item)} disabled={busy || !mine.isSuccess} />}
          </GroupCard>
        );
      }}
      ListEmptyComponent={
        <ListState query={open} skeletonHeight={110}
          empty={{ icon: <UsersRound color={colors.gray300} size={40} />, title: query ? 'No groups match your search' : 'No public groups yet' }} />
      }
      ListFooterComponent={
        <PagedFooter loaded={open.items.length} total={open.total} hasMore={!!open.hasNextPage} loading={open.isFetchingNextPage} failed={open.isFetchNextPageError} onMore={() => void open.fetchNextPage()} />
      }
    />
  );
}

function GroupCard({ group, note, role, children }: { group?: Group | null; note?: string | null; role?: string; children?: ReactNode }) {
  const router = useRouter();
  const dates = dayRange(group?.departureDate, group?.returnDate);
  const members = typeof group?.enrolledCount === 'number'
    ? group.capacity ? `${group.enrolledCount} of ${group.capacity} places taken` : countLabel(group.enrolledCount, 'member')
    : null;
  return (
    <View style={s.card}>
      <Pressable disabled={!group?.id} onPress={() => { if (group) router.push({ pathname: '/group/[id]', params: { id: group.id } }); }} accessibilityRole="button" accessibilityLabel={`Open ${group?.name ?? 'group'}`}>
        <Text style={[s.name, { color: colors.brand600 }]}>{group?.name ?? 'Group'}</Text>
      </Pressable>
      <Text style={s.meta}>{[group?.tripType ? humanize(group.tripType) : null, members, role && role !== 'MEMBER' ? humanize(role) : null].filter(Boolean).join(' · ')}</Text>
      {dates ? <View style={s.dates}><CalendarDays color={colors.gray400} size={12} /><Text style={s.meta}>{dates}</Text></View> : null}
      {note ? <Text style={s.body}>“{note}”</Text> : group?.description ? <Text style={s.body} numberOfLines={3}>{group.description}</Text> : null}
      <View style={s.actions}>{children}</View>
    </View>
  );
}

const s = StyleSheet.create({
  section: { fontSize: fontSize.base, fontFamily: font.headingSemi, color: colors.gray900 },
  card: { backgroundColor: colors.white, borderRadius: radius.xl, padding: spacing.lg, borderWidth: 1, borderColor: colors.gray100, gap: 4 },
  name: { fontSize: fontSize.base, fontFamily: font.headingSemi, color: colors.gray900 },
  meta: { fontSize: fontSize.xs, color: colors.gray500 },
  dates: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  body: { fontSize: fontSize.sm, color: colors.gray700, lineHeight: 20, marginTop: 4 },
  actions: { flexDirection: 'row', justifyContent: 'flex-end', gap: spacing.sm, marginTop: spacing.xs },
});
