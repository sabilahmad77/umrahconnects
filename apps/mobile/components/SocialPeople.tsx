import { ActivityIndicator, Alert, Pressable, StyleSheet, View } from 'react-native';
import { Text } from '@/components/Type';
import { ErrorState } from '@/components/States';
import { useDiscoverPeople, useFollow } from '@/hooks/use-api';
import { describeApiError } from '@/lib/api';
import { countLabel } from '@/lib/pure/lists';
import { colors, font, fontSize, radius, spacing } from '@/lib/theme';

interface Person {
  /** Social account id: what a follow is addressed to. */
  id: string;
  displayName?: string | null;
  city?: string | null;
  followerCount?: number | null;
  isFollowing?: boolean;
}

/** People to follow, above the "Following" posts. */
export function PeopleToFollow({ search, canFollow }: { search?: string; canFollow: boolean }) {
  const people = useDiscoverPeople({ search, limit: search ? 10 : 5 });
  const follow = useFollow();
  const items: Person[] = people.data ?? [];

  const toggle = (person: Person) => follow.mutate(
    { accountId: person.id, following: !person.isFollowing },
    { onError: (e) => Alert.alert(person.isFollowing ? 'Could not unfollow' : 'Could not follow', describeApiError(e).message) },
  );

  return (
    <View style={s.card}>
      <Text style={s.title}>{search ? 'People' : 'People to follow'}</Text>
      {people.isLoading ? <ActivityIndicator color={colors.brand500} />
        : people.isError ? <ErrorState error={people.error} onRetry={() => void people.refetch()} compact />
        : items.length === 0 ? <Text style={s.meta}>{search ? 'No people match your search.' : 'No one to follow yet.'}</Text>
        : items.map((person) => {
          const name = person.displayName || 'Member';
          const busy = follow.isPending && follow.variables?.accountId === person.id;
          const meta = [person.city, typeof person.followerCount === 'number' ? countLabel(person.followerCount, 'follower') : null].filter(Boolean).join(' · ');
          return (
            <View key={person.id} style={s.row}>
              <View style={s.avatar}><Text style={s.avatarText}>{name.trim().charAt(0).toUpperCase()}</Text></View>
              <View style={{ flex: 1 }}>
                <Text style={s.name} numberOfLines={1}>{name}</Text>
                {meta ? <Text style={s.meta} numberOfLines={1}>{meta}</Text> : null}
              </View>
              {canFollow ? (
                <Pressable onPress={() => toggle(person)} disabled={follow.isPending} style={[s.button, person.isFollowing && s.buttonOn]}
                  accessibilityRole="button" accessibilityLabel={`${person.isFollowing ? 'Unfollow' : 'Follow'} ${name}`}>
                  {busy ? <ActivityIndicator size="small" color={person.isFollowing ? colors.brand600 : colors.white} />
                    : <Text style={[s.buttonText, person.isFollowing && s.buttonTextOn]}>{person.isFollowing ? 'Unfollow' : 'Follow'}</Text>}
                </Pressable>
              ) : null}
            </View>
          );
        })}
    </View>
  );
}

const s = StyleSheet.create({
  card: { backgroundColor: colors.white, borderRadius: radius.xl, padding: spacing.lg, borderWidth: 1, borderColor: colors.gray100, gap: spacing.md },
  title: { fontSize: fontSize.base, fontFamily: font.headingSemi, color: colors.gray900 },
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  avatar: { width: 38, height: 38, borderRadius: 19, backgroundColor: colors.brand500, alignItems: 'center', justifyContent: 'center' },
  avatarText: { color: colors.white, fontFamily: font.heading, fontSize: fontSize.sm },
  name: { fontSize: fontSize.sm, fontFamily: font.headingSemi, color: colors.gray900 },
  meta: { fontSize: fontSize.xs, color: colors.gray500, marginTop: 1 },
  button: { minWidth: 84, alignItems: 'center', paddingHorizontal: spacing.md, paddingVertical: 8, borderRadius: radius.full, borderWidth: 1, borderColor: colors.brand500, backgroundColor: colors.brand500 },
  buttonOn: { backgroundColor: colors.white },
  buttonText: { fontSize: fontSize.xs, color: colors.white, fontFamily: font.bodySemi },
  buttonTextOn: { color: colors.brand600 },
});
