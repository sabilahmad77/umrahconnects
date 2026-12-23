import { useMemo, useState } from 'react';
import { Alert, FlatList, Pressable, RefreshControl, StyleSheet, View } from 'react-native';
import { CalendarCheck2 } from 'lucide-react-native';
import { Card, StatusBadge } from '@/components/UI';
import { ListState, RequireModule, useRefresh } from '@/components/States';
import { FilterChips, SearchField } from '@/components/ListControls';
import { useReceivedBookings, useUpdateReceivedBooking } from '@/hooks/use-api';
import { describeApiError } from '@/lib/api';
import { humanize } from '@/lib/pure/documents';
import { formatMoney, providerBookingMoves } from '@/lib/pure/payments';
import { colors, fontSize, page, radius, spacing } from '@/lib/theme';
import { Text } from '@/components/Type';

const STATUSES = ['PENDING', 'CONFIRMED', 'PAID', 'COMPLETED', 'CANCELLED', 'REFUNDED'];
const STATUS_TONE: Record<string, any> = { PENDING: 'yellow', CONFIRMED: 'blue', PAID: 'green', COMPLETED: 'purple', CANCELLED: 'red', REFUNDED: 'gray' };
const MOVE_LABEL: Record<string, string> = { CONFIRMED: 'Confirm', COMPLETED: 'Mark completed', CANCELLED: 'Cancel' };

export default function ReceivedBookingsRoute() {
  return <RequireModule module="receivedBookings"><ReceivedBookings /></RequireModule>;
}

/** Bookings customers placed on this organization's listings (GET /marketplace/bookings). Payment status is the server's. */
function ReceivedBookings() {
  const list = useReceivedBookings();
  const update = useUpdateReceivedBooking();
  const { refreshing, onRefresh } = useRefresh(list);
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const items = useMemo(() => {
    const q = search.trim().toLowerCase();
    return (list.data ?? []).filter((b) =>
      (!status || b.status === status) &&
      (!q || [b.listing?.name, b.customerName, b.customerEmail].some((f) => String(f ?? '').toLowerCase().includes(q))));
  }, [list.data, search, status]);

  const move = async (id: string, next: string) => {
    setBusy(id);
    try { await update.mutateAsync({ id, status: next }); }
    catch (e) { Alert.alert('The booking was not changed', describeApiError(e).message); }
    finally { setBusy(null); }
  };

  const onMove = (b: any, next: string) => {
    if (next !== 'CANCELLED') return void move(b.id, next);
    Alert.alert('Cancel this booking?', 'The customer is told. Refund anything already paid from the website.', [
      { text: 'Keep', style: 'cancel' },
      { text: 'Cancel booking', style: 'destructive', onPress: () => void move(b.id, next) },
    ]);
  };

  return (
    <FlatList
      style={{ backgroundColor: colors.gray50 }}
      contentContainerStyle={{ ...page, padding: spacing.lg, gap: spacing.sm, paddingBottom: spacing['3xl'] }}
      data={items}
      keyExtractor={(b) => b.id}
      keyboardShouldPersistTaps="handled"
      ListHeaderComponent={
        <View style={{ gap: spacing.md, marginBottom: spacing.xs }}>
          <SearchField value={search} onChangeText={setSearch} placeholder="Search listing or customer…" />
          <FilterChips options={STATUSES} value={status} onChange={setStatus} />
        </View>
      }
      renderItem={({ item }) => (
        <Card>
          <View style={s.head}>
            <View style={{ flex: 1 }}>
              <Text style={s.name} numberOfLines={2}>{item.listing?.name ?? 'Listing'}</Text>
              <Text style={s.meta} numberOfLines={1}>
                {item.customerName ?? 'Customer'} · {item.partySize} {item.partySize === 1 ? 'person' : 'people'}
                {item.startDate ? ` · ${new Date(item.startDate).toLocaleDateString()}` : ''}
              </Text>
            </View>
            <StatusBadge label={humanize(item.status)} tone={STATUS_TONE[item.status] ?? 'gray'} />
          </View>
          <Text style={s.amount}>{formatMoney(item.totalAmountCents, item.currency)} · {humanize(item.paymentStatus)}</Text>
          <View style={s.actions}>
            {providerBookingMoves(item.status).map((next) => (
              <Pressable key={next} onPress={() => onMove(item, next)} disabled={busy === item.id} style={[s.action, busy === item.id && { opacity: 0.5 }]} accessibilityRole="button">
                <Text style={[s.actionText, next === 'CANCELLED' && { color: colors.red600 }]}>{MOVE_LABEL[next]}</Text>
              </Pressable>
            ))}
          </View>
        </Card>
      )}
      ListEmptyComponent={
        <ListState query={list} skeletons={4} empty={{
          icon: <CalendarCheck2 color={colors.gray300} size={40} />,
          title: search || status ? 'No matching bookings' : 'No bookings received yet',
        }} />
      }
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} />}
    />
  );
}

const s = StyleSheet.create({
  head: { flexDirection: 'row', gap: spacing.md, alignItems: 'flex-start' },
  name: { fontSize: fontSize.base, fontWeight: '600', color: colors.gray800 },
  meta: { fontSize: fontSize.xs, color: colors.gray500, marginTop: 2 },
  amount: { fontSize: fontSize.sm, fontWeight: '700', color: colors.brand600, marginTop: spacing.sm },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: spacing.sm },
  action: { paddingHorizontal: 12, paddingVertical: 8, borderRadius: radius.lg, borderWidth: 1, borderColor: colors.gray200, backgroundColor: colors.white },
  actionText: { fontSize: fontSize.xs, fontWeight: '600', color: colors.gray700 },
});
