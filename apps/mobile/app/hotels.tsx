import { useState } from 'react';
import { useRouter } from 'expo-router';
import { FlatList, Pressable, RefreshControl, StyleSheet, View } from 'react-native';
import { Building2, CalendarCheck2, MapPin, Plus, Star } from 'lucide-react-native';
import { SmallButton } from '@/components/Actions';
import { HotelForm } from '@/components/ops/HotelForms';
import { Card, StatusBadge } from '@/components/UI';
import { ListState, num, RequireModule, useRefresh } from '@/components/States';
import { PagedFooter, SearchField, useDebounced } from '@/components/ListControls';
import { useAuthStore } from '@/lib/auth-store';
import { hasCapability } from '@/lib/pure/access';
import { countLabel, searchParam } from '@/lib/pure/lists';
import { useHotelStats, usePagedList } from '@/hooks/use-api';
import { colors, fontSize, page, radius, spacing } from '@/lib/theme';
import { Text } from '@/components/Type';

export default function HotelsRoute() {
  return <RequireModule module="hotels"><HotelsScreen /></RequireModule>;
}

function HotelsScreen() {
  const router = useRouter();
  const canManage = hasCapability(useAuthStore((st) => st.profile), 'hotel:allotment:manage');
  const [open, setOpen] = useState(false);

  const [search, setSearch] = useState('');
  const query = searchParam(useDebounced(search));
  // The server searches and pages, so a hotel past the first page is still found.
  const list = usePagedList(['hotels', 'list'], '/hotels', { search: query });
  const stats = useHotelStats();
  const items: any[] = list.items;
  const { refreshing, onRefresh } = useRefresh(list, stats);

  return (
    <View style={{ flex: 1, backgroundColor: colors.gray50 }}>
      <FlatList
        contentContainerStyle={{ ...page, padding: spacing.lg, paddingBottom: 120 }}
        data={items}
        keyExtractor={(it) => it.id}
        keyboardShouldPersistTaps="handled"
        ListHeaderComponent={
          <View style={{ gap: spacing.md, marginBottom: spacing.md }}>
            <View style={{ flexDirection: 'row', gap: spacing.md }}>
              <Card style={{ flex: 1 }}>
                <Text style={s.statLabel}>Total properties</Text>
                <Text style={s.statValue}>{num(stats.data?.hotels?.total)}</Text>
              </Card>
              <Card style={{ flex: 1 }}>
                <Text style={s.statLabel}>Rooms available</Text>
                <Text style={[s.statValue, { color: colors.green600 }]}>{num(stats.data?.rooms?.available)}</Text>
              </Card>
            </View>
            <Card style={s.link}>
              <CalendarCheck2 color={colors.brand600} size={20} />
              <Text style={[s.name, { flex: 1 }]}>Hotel bookings</Text>
              <SmallButton title="Open" label="Open hotel bookings" onPress={() => router.push('/hotel-bookings' as any)} />
            </Card>
            <SearchField value={search} onChangeText={setSearch} placeholder="Search hotels by name…" />
          </View>
        }
        ItemSeparatorComponent={() => <View style={{ height: spacing.sm }} />}
        renderItem={({ item }) => (
          <Pressable onPress={() => router.push({ pathname: '/hotel/[id]', params: { id: item.id } } as any)} accessibilityRole="button">
          <Card>
            <View style={{ flexDirection: 'row', gap: spacing.md }}>
              <View style={s.iconBox}>
                <Building2 color={colors.brand600} size={24} />
              </View>
              <View style={{ flex: 1 }}>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                  <Text style={s.name}>{item.name}</Text>
                  {item.starRating ? (
                    <View style={{ flexDirection: 'row', gap: 2 }}>
                      {Array.from({ length: item.starRating }).map((_, i) => (
                        <Star key={i} color={colors.yellow500} fill={colors.yellow500} size={11} />
                      ))}
                    </View>
                  ) : null}
                </View>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4, marginTop: 4 }}>
                  <MapPin color={colors.gray400} size={12} />
                  <Text style={s.meta}>{item.city ?? '—'}</Text>
                </View>
                {item.distanceToHaram != null && (
                  <Text style={s.distance}>{item.distanceToHaram}m from Haram · {num(item.availableRooms)} of {countLabel(item.totalRooms, 'room')} free</Text>
                )}
              </View>
              <StatusBadge label={item.status ? String(item.status).replace(/_/g, ' ') : '—'} tone={item.status === 'ACTIVE' ? 'green' : 'gray'} />
            </View>
          </Card>
          </Pressable>
        )}
        ListEmptyComponent={
          <ListState query={list} empty={{ icon: <Building2 color={colors.gray300} size={40} />, title: query ? 'No hotels match your search' : 'No hotels yet', subtitle: !query && canManage ? 'Tap + to add your first hotel.' : undefined }} />
        }
        ListFooterComponent={
          <PagedFooter loaded={items.length} total={list.total} hasMore={!!list.hasNextPage} loading={list.isFetchingNextPage} failed={list.isFetchNextPageError} onMore={() => void list.fetchNextPage()} />
        }
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} />}
      />

      {canManage ? (
        <Pressable testID="add" style={s.fab} onPress={() => setOpen(true)} accessibilityRole="button" accessibilityLabel="Add hotel">
          <Plus color={colors.white} size={24} />
        </Pressable>
      ) : null}

      {open ? <HotelForm onClose={() => setOpen(false)} /> : null}
    </View>
  );
}

const s = StyleSheet.create({
  statLabel: { fontSize: fontSize.xs, color: colors.gray500 },
  statValue: { fontSize: fontSize['2xl'], fontWeight: '700', color: colors.gray900, marginTop: 4 },
  link: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  iconBox: { width: 48, height: 48, borderRadius: radius.lg, backgroundColor: colors.brand50, alignItems: 'center', justifyContent: 'center' },
  name: { fontSize: fontSize.base, fontWeight: '700', color: colors.gray900, flexShrink: 1 },
  meta: { fontSize: fontSize.xs, color: colors.gray500 },
  distance: { fontSize: 11, color: colors.brand600, marginTop: 4, fontWeight: '500' },

  fab: {
    position: 'absolute', bottom: 24, right: 24,
    width: 56, height: 56, borderRadius: 28,
    backgroundColor: colors.brand500, alignItems: 'center', justifyContent: 'center',
    shadowColor: colors.brand500, shadowOpacity: 0.4, shadowRadius: 12, shadowOffset: { width: 0, height: 6 }, elevation: 8,
  },

});
