import { FlatList, Linking, Pressable, RefreshControl, StyleSheet, Text, View } from 'react-native';
import { Wallet } from 'lucide-react-native';
import { Card, StatusBadge } from '@/components/UI';
import { ListState, RequireModule, useRefresh } from '@/components/States';
import { useMyListingBookings } from '@/hooks/use-api';
import { WEB_URL } from '@/lib/config';
import { colors, fmtSAR, fontSize, spacing } from '@/lib/theme';

const STATUS_TONE: Record<string, any> = { PENDING: 'yellow', CONFIRMED: 'blue', PAID: 'green', COMPLETED: 'purple', CANCELLED: 'red', REFUNDED: 'gray' };
const PAYMENT_TONE: Record<string, any> = { UNPAID: 'yellow', PARTIAL: 'blue', PAID: 'green', REFUNDED: 'gray' };

export default function MyBookingsRoute() {
  return <RequireModule module="myBookings"><MyBookings /></RequireModule>;
}

/**
 * A traveler's marketplace bookings (GET /marketplace/bookings/mine). Payment status is
 * shown exactly as the server reports it. Paying uses the web checkout (Stripe
 * Elements), which has no hosted-page URL the app could open, so it stays on the web.
 */
function MyBookings() {
  const list = useMyListingBookings();
  const { refreshing, onRefresh } = useRefresh(list);
  const items: any[] = Array.isArray(list.data) ? list.data : list.data?.items ?? [];

  return (
    <FlatList
      style={{ backgroundColor: colors.gray50 }}
      contentContainerStyle={{ padding: spacing.lg, gap: spacing.sm, paddingBottom: spacing['3xl'] }}
      data={items}
      keyExtractor={(b) => b.id}
      ListHeaderComponent={WEB_URL && items.some((b) => b.paymentStatus !== 'PAID' && b.status === 'CONFIRMED') ? (
        <Pressable onPress={() => void Linking.openURL(`${WEB_URL}/my-bookings`)} style={s.payBanner} accessibilityRole="link">
          <Text style={s.payText}>Pay confirmed bookings securely on the Umrah Connect website →</Text>
        </Pressable>
      ) : null}
      renderItem={({ item }) => (
        <Card>
          <Text style={s.title} numberOfLines={2}>{item.listing?.name ?? 'Marketplace service'}</Text>
          <View style={s.badges}>
            <StatusBadge label={item.status} tone={STATUS_TONE[item.status] ?? 'gray'} />
            <StatusBadge label={`Payment: ${item.paymentStatus}`} tone={PAYMENT_TONE[item.paymentStatus] ?? 'gray'} />
          </View>
          <View style={s.foot}>
            <Text style={s.amount}>{fmtSAR(Number(item.totalAmountCents))}</Text>
            <Text style={s.meta}>
              {item.partySize} {item.partySize === 1 ? 'person' : 'people'}
              {item.startDate ? ` · ${new Date(item.startDate).toLocaleDateString()}` : ''}
            </Text>
          </View>
        </Card>
      )}
      ListEmptyComponent={
        <ListState query={list} empty={{ icon: <Wallet color={colors.gray300} size={40} />, title: 'No bookings yet', subtitle: 'Request a service from the Marketplace tab.' }} />
      }
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} />}
    />
  );
}

const s = StyleSheet.create({
  title: { fontSize: fontSize.base, fontWeight: '700', color: colors.gray900 },
  badges: { flexDirection: 'row', gap: 6, marginTop: spacing.sm, flexWrap: 'wrap' },
  foot: { flexDirection: 'row', justifyContent: 'space-between', marginTop: spacing.md },
  amount: { fontSize: fontSize.base, fontWeight: '700', color: colors.brand600 },
  meta: { fontSize: fontSize.xs, color: colors.gray500 },
  payBanner: { backgroundColor: colors.brand50, padding: spacing.md, borderRadius: 14, marginBottom: spacing.sm },
  payText: { color: colors.brand600, fontWeight: '600', fontSize: fontSize.sm },
});
