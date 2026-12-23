import { type ReactNode, useState } from 'react';
import { Alert, FlatList, Pressable, RefreshControl, StyleSheet, View } from 'react-native';
import { CalendarDays, UsersRound } from 'lucide-react-native';
import { PagedFooter, SearchField, useDebounced } from '@/components/ListControls';
import { ErrorState, ListState, useRefresh } from '@/components/States';
import { Text } from '@/components/Type';
import { useGroupInvites, useGroupMembership, useMyGroups, usePagedList, useRespondToInvite } from '@/hooks/use-api';
import { describeApiError } from '@/lib/api';
import { humanize } from '@/lib/pure/documents';
import { countLabel, searchParam } from '@/lib/pure/lists';
import { colors, font, fontSize, radius, spacing } from '@/lib/theme';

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

/** The dates are calendar days, so they are read as UTC and never shift with the phone's time zone. */
const day = (iso?: string | null) => {
  const date = new Date(iso ?? '');
  return Number.isNaN(date.getTime()) ? null : date.toLocaleDateString(undefined, { timeZone: 'UTC' });
};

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
      contentContainerStyle={{ padding: spacing.lg, paddingBottom: 60, gap: spacing.md }}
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
              <Button title="Decline" label={`Decline ${invite.group?.name ?? 'invitation'}`} onPress={() => answer(invite, false)} disabled={busy} quiet />
              <Button title="Accept" label={`Accept ${invite.group?.name ?? 'invitation'}`} onPress={() => answer(invite, true)} disabled={busy} />
            </GroupCard>
          ))}

          <Text style={s.section}>Your groups</Text>
          {mine.isError ? <ErrorState error={mine.error} onRetry={() => void mine.refetch()} compact />
            : myGroups.length === 0 && !mine.isLoading ? <Text style={s.meta}>You have not joined a group yet.</Text> : null}
          {myGroups.map((g) => (
            <GroupCard key={g.id} group={g} role={g.membership?.role}>
              {g.membership?.role === 'OWNER' ? null : <Button title="Leave" label={`Leave ${g.name}`} onPress={() => leave(g)} disabled={busy} quiet />}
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
              : <Button title="Join" label={`Join ${item.name}`} onPress={() => join(item)} disabled={busy || !mine.isSuccess} />}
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
  const dates = [day(group?.departureDate), day(group?.returnDate)].filter(Boolean).join(' – ');
  const members = typeof group?.enrolledCount === 'number'
    ? group.capacity ? `${group.enrolledCount} of ${group.capacity} places taken` : countLabel(group.enrolledCount, 'member')
    : null;
  return (
    <View style={s.card}>
      <Text style={s.name}>{group?.name ?? 'Group'}</Text>
      <Text style={s.meta}>{[group?.tripType ? humanize(group.tripType) : null, members, role && role !== 'MEMBER' ? humanize(role) : null].filter(Boolean).join(' · ')}</Text>
      {dates ? <View style={s.dates}><CalendarDays color={colors.gray400} size={12} /><Text style={s.meta}>{dates}</Text></View> : null}
      {note ? <Text style={s.body}>“{note}”</Text> : group?.description ? <Text style={s.body} numberOfLines={3}>{group.description}</Text> : null}
      <View style={s.actions}>{children}</View>
    </View>
  );
}

function Button({ title, label, onPress, disabled, quiet }: { title: string; label: string; onPress: () => void; disabled?: boolean; quiet?: boolean }) {
  return (
    <Pressable onPress={onPress} disabled={disabled} style={[s.button, quiet && s.quiet, disabled && { opacity: 0.6 }]} accessibilityRole="button" accessibilityLabel={label}>
      <Text style={[s.buttonText, quiet && { color: colors.gray700 }]}>{title}</Text>
    </Pressable>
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
  button: { paddingHorizontal: spacing.lg, paddingVertical: 8, borderRadius: radius.full, borderWidth: 1, borderColor: colors.brand500, backgroundColor: colors.brand500 },
  quiet: { backgroundColor: colors.white, borderColor: colors.gray200 },
  buttonText: { fontSize: fontSize.xs, color: colors.white, fontFamily: font.bodySemi },
});
