import { useState } from 'react';
import { FlatList, RefreshControl, ScrollView, StyleSheet, TouchableOpacity, View } from 'react-native';
import { useRouter } from 'expo-router';
import { SafeAreaView } from 'react-native-safe-area-context';
import { BookOpen } from 'lucide-react-native';
import { Card, ScreenTitle, StatusBadge } from '@/components/UI';
import { ListState, RequireModule, useRefresh } from '@/components/States';
import { PagedFooter, SearchField, useDebounced } from '@/components/ListControls';
import { usePagedList } from '@/hooks/use-api';
import { SmallButton } from '@/components/Actions';
import { NewBookingForm } from '@/components/ops/BookingForms';
import { useAuthStore } from '@/lib/auth-store';
import { hasCapability } from '@/lib/pure/access';
import { countLabel } from '@/lib/pure/lists';
import { formatMoney } from '@/lib/pure/payments';
import { colors, fontSize, page, radius, spacing } from '@/lib/theme';
import { Text } from '@/components/Type';

// The API's booking statuses (platform/api BookingStatus).
export const BOOKING_STATUS_TONE: Record<string, any> = {
  DRAFT: 'gray', CONFIRMED: 'green', PARTIALLY_PAID: 'yellow', FULLY_PAID: 'green',
  VISA_PROCESSING: 'blue', TRAVELING: 'brand', COMPLETED: 'purple', CANCELLED: 'red', REFUNDED: 'gray',
};
const FILTERS = ['ALL', 'DRAFT', 'CONFIRMED', 'PARTIALLY_PAID', 'FULLY_PAID', 'TRAVELING', 'COMPLETED', 'CANCELLED'];

export default function BookingsRoute() {
  return <RequireModule module="bookings"><BookingsScreen /></RequireModule>;
}

function BookingsScreen() {
  const router = useRouter();
  const profile = useAuthStore((st) => st.profile);
  const [filter, setFilter] = useState('ALL');
  const [search, setSearch] = useState('');
  const query = useDebounced(search.trim());
  const list = usePagedList(['bookings', 'list'], '/bookings', { search: query || undefined, status: filter !== 'ALL' ? filter : undefined });
  const { refreshing, onRefresh } = useRefresh(list);
  const canCreate = hasCapability(profile, 'booking:booking:create') && hasCapability(profile, 'booking:package:read') && hasCapability(profile, 'crm:pilgrim:read');
  const [creating, setCreating] = useState(false);
  const open = (id: string) => router.push({ pathname: '/booking/[id]', params: { id } } as any);
  const items: any[] = list.items;

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: colors.gray50 }} edges={['top']}>
      <FlatList
        contentContainerStyle={{ ...page, padding: spacing.lg, paddingBottom: spacing['3xl'] }}
        data={items}
        keyExtractor={(it) => it.id}
        keyboardShouldPersistTaps="handled"
        ListHeaderComponent={
          <View style={{ gap: spacing.md }}>
            <ScreenTitle title="Bookings" subtitle={typeof list.total === 'number' ? countLabel(list.total, 'booking') : undefined} />
            {canCreate ? <SmallButton title="New booking" onPress={() => setCreating(true)} /> : null}
            <SearchField value={search} onChangeText={setSearch} placeholder="Search booking reference…" />
            {/* Filters */}
            <ScrollView horizontal keyboardShouldPersistTaps="handled" showsHorizontalScrollIndicator={false} contentContainerStyle={s.filterRow}>
              {FILTERS.map(f => (
                <TouchableOpacity
                  key={f}
                  accessibilityRole="button"
                  accessibilityState={{ selected: filter === f }}
                  onPress={() => setFilter(f)}
                  style={[s.filterChip, filter === f && s.filterChipActive]}
                >
                  <Text style={[s.filterText, filter === f && s.filterTextActive]}>{f.replace(/_/g, ' ')}</Text>
                </TouchableOpacity>
              ))}
            </ScrollView>
          </View>
        }
        ItemSeparatorComponent={() => <View style={{ height: spacing.sm }} />}
        renderItem={({ item }) => (
          <TouchableOpacity activeOpacity={0.7} onPress={() => open(item.id)} accessibilityRole="button">
            <Card>
              <View style={s.bookingHead}>
                <View style={{ flex: 1 }}>
                  <Text style={s.bookingRef} numberOfLines={1}>
                    {item.bookingRef ?? item.id?.slice(0, 8)}
                  </Text>
                  <Text style={s.bookingMeta} numberOfLines={1}>
                    {item.package?.name ?? item.package?.title ?? 'No package'}
                    {item.departureDate ? ` · departs ${new Date(item.departureDate).toLocaleDateString()}` : ''}
                  </Text>
                </View>
                <StatusBadge label={item.status?.replace(/_/g, ' ') ?? '—'} tone={BOOKING_STATUS_TONE[item.status] ?? 'gray'} />
              </View>
              <View style={s.bookingFoot}>
                <Text style={s.bookingAmount}>{formatMoney(item.totalAmountCents, item.currency)}</Text>
                <Text style={s.bookingDate}>Paid {formatMoney(item.paidAmountCents, item.currency)}</Text>
              </View>
            </Card>
          </TouchableOpacity>
        )}
        ListEmptyComponent={
          <ListState query={list} skeletonHeight={90} skeletons={4}
            empty={{ icon: <BookOpen color={colors.gray300} size={40} />, title: query ? 'No bookings match your search' : filter === 'ALL' ? 'No bookings yet' : 'No bookings with this status', subtitle: canCreate && !query && filter === 'ALL' ? 'Create one from a package and a traveler.' : undefined }} />
        }
        ListFooterComponent={
          <PagedFooter loaded={items.length} total={list.total} hasMore={!!list.hasNextPage} loading={list.isFetchingNextPage} failed={list.isFetchNextPageError} onMore={() => void list.fetchNextPage()} />
        }
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} />}
      />
      {creating ? <NewBookingForm onClose={() => setCreating(false)} onCreated={(b) => { if (b?.id) open(b.id); }} /> : null}
    </SafeAreaView>
  );
}

const s = StyleSheet.create({
  filterRow: { flexDirection: 'row', gap: 6, paddingBottom: spacing.sm },
  filterChip: {
    paddingHorizontal: spacing.md, paddingVertical: 6,
    borderRadius: radius.full, borderWidth: 1, borderColor: colors.gray200,
    backgroundColor: colors.white,
  },
  filterChipActive: { backgroundColor: colors.brand500, borderColor: colors.brand500 },
  filterText: { fontSize: 11, color: colors.gray600, fontWeight: '600' },
  filterTextActive: { color: colors.white },
  bookingHead: { flexDirection: 'row', alignItems: 'flex-start', gap: spacing.md },
  bookingRef: { fontSize: fontSize.base, fontWeight: '700', color: colors.gray900 },
  bookingMeta: { fontSize: fontSize.xs, color: colors.gray500, marginTop: 2 },
  bookingFoot: { flexDirection: 'row', justifyContent: 'space-between', marginTop: spacing.md },
  bookingAmount: { fontSize: fontSize.base, fontWeight: '700', color: colors.brand600 },
  bookingDate: { fontSize: fontSize.xs, color: colors.gray400 },
});
