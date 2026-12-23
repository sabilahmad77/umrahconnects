import { useState } from 'react';
import { Alert, FlatList, Pressable, RefreshControl, StyleSheet, View } from 'react-native';
import { Wallet } from 'lucide-react-native';
import { Card, StatusBadge } from '@/components/UI';
import { ListState, RequireModule, useRefresh } from '@/components/States';
import { ChipPicker, FormSheet } from '@/components/Forms';
import { PayOnWebsite } from '@/components/PayOnWebsite';
import { useCancelMyListingBooking, useMyListingBookings, useRateSeller } from '@/hooks/use-api';
import { describeApiError } from '@/lib/api';
import { canPayListingBooking, customerMayCancel, formatMoney, listingBookingPaymentLabel, mayRateSeller, sellerLabel, webPages } from '@/lib/pure/payments';
import { colors, fontSize, page, spacing } from '@/lib/theme';
import { Text } from '@/components/Type';

const STATUS_TONE: Record<string, any> = { PENDING: 'yellow', CONFIRMED: 'blue', PAID: 'green', COMPLETED: 'purple', CANCELLED: 'red', REFUNDED: 'gray' };
const PAYMENT_TONE: Record<string, any> = { UNPAID: 'yellow', PARTIAL: 'blue', PAID: 'green', REFUNDED: 'gray' };

export default function MyBookingsRoute() {
  return <RequireModule module="myBookings"><MyBookings /></RequireModule>;
}

/**
 * A traveler's marketplace bookings (GET /marketplace/bookings/mine). Payment status is
 * shown exactly as the server reports it. Paying happens on the website's own page (its
 * checkout is Stripe Elements, with no hosted URL to open directly); on return the list is
 * re-read from the server.
 */
function MyBookings() {
  const list = useMyListingBookings();
  const cancel = useCancelMyListingBooking();
  const [cancelling, setCancelling] = useState<string | null>(null);
  const [rating, setRating] = useState<any>(null);
  const { refreshing, onRefresh } = useRefresh(list);
  const items: any[] = Array.isArray(list.data) ? list.data : list.data?.items ?? [];

  const confirmCancel = (b: any) => Alert.alert(
    'Cancel this booking?',
    'The provider is told that you cancelled. Nothing has been paid, so there is nothing to refund.',
    [
      { text: 'Keep booking', style: 'cancel' },
      {
        text: 'Cancel booking', style: 'destructive',
        onPress: async () => {
          setCancelling(b.id);
          try { await cancel.mutateAsync(b.id); }
          // For example a payment started meanwhile, or the provider already confirmed.
          catch (e) { Alert.alert('The booking could not be cancelled', describeApiError(e).message); }
          finally { setCancelling(null); }
        },
      },
    ],
  );

  return (
    <>
    {rating ? <RateSellerSheet booking={rating} onClose={() => setRating(null)} /> : null}
    <FlatList
      keyboardShouldPersistTaps="handled"
      style={{ backgroundColor: colors.gray50 }}
      contentContainerStyle={{ ...page, padding: spacing.lg, gap: spacing.sm, paddingBottom: spacing['3xl'] }}
      data={items}
      keyExtractor={(b) => b.id}
      renderItem={({ item }) => (
        <Card>
          <Text style={s.title} numberOfLines={2}>{item.listing?.name ?? 'Marketplace service'}</Text>
          {item.listing?.vendor?.name ? <Text style={s.meta}>Seller: {sellerLabel(item.listing.vendor)}</Text> : null}
          <View style={s.badges}>
            <StatusBadge label={item.status} tone={STATUS_TONE[item.status] ?? 'gray'} />
            <StatusBadge label={`Payment: ${listingBookingPaymentLabel(item)}`} tone={PAYMENT_TONE[item.paymentStatus] ?? 'gray'} />
          </View>
          <View style={s.foot}>
            <Text style={s.amount}>{formatMoney(item.totalAmountCents, item.currency)}</Text>
            <Text style={s.meta}>
              {item.partySize} {item.partySize === 1 ? 'person' : 'people'}
              {item.startDate ? ` · ${new Date(item.startDate).toLocaleDateString()}` : ''}
            </Text>
          </View>
          {Number(item.heldCents ?? 0) > 0 ? (
            <Text style={s.meta}>
              A payment of {formatMoney(item.heldCents, item.heldCurrency ?? item.currency)} is on hold until the provider refunds it. Do not pay again.
            </Text>
          ) : Number(item.refundedCents ?? 0) > 0 || item.paymentStatus === 'PARTIAL' ? (
            <Text style={s.meta}>
              Paid {formatMoney(item.paidCents, item.currency)}
              {Number(item.refundedCents ?? 0) > 0 ? ` · Refunded ${formatMoney(item.refundedCents, item.currency)}` : ''}
            </Text>
          ) : null}
          {canPayListingBooking(item) ? (
            <View style={{ marginTop: spacing.md }}>
              <PayOnWebsite
                url={webPages.myBookings}
                onReturn={list.refetch}
                label={item.paymentStatus === 'PARTIAL' ? 'Pay the balance on the website' : 'Pay on the website'}
              />
            </View>
          ) : null}
          {mayRateSeller(item) ? (
            <Pressable onPress={() => setRating(item)} style={s.cancel} accessibilityRole="button" hitSlop={6}>
              <Text style={s.rateText}>{item.rating ? `Your rating: ${item.rating.score} of 5. Change` : 'Rate the seller'}</Text>
            </Pressable>
          ) : null}
          {customerMayCancel(item) ? (
            <Pressable onPress={() => confirmCancel(item)} disabled={cancelling === item.id} style={s.cancel} accessibilityRole="button" hitSlop={6}>
              <Text style={s.cancelText}>{cancelling === item.id ? 'Cancelling…' : 'Cancel booking'}</Text>
            </Pressable>
          ) : null}
        </Card>
      )}
      ListEmptyComponent={
        <ListState query={list} empty={{ icon: <Wallet color={colors.gray300} size={40} />, title: 'No bookings yet', subtitle: 'Request a service from the Marketplace tab.' }} />
      }
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} />}
    />
    </>
  );
}

const SCORES = ['1', '2', '3', '4', '5'] as const;
const SCORE_LABEL: Record<string, string> = { 1: '1 Poor', 2: '2 Fair', 3: '3 Good', 4: '4 Very good', 5: '5 Excellent' };

function RateSellerSheet({ booking, onClose }: { booking: any; onClose: () => void }) {
  const rate = useRateSeller();
  const [score, setScore] = useState(booking.rating ? String(booking.rating.score) : '');
  const [error, setError] = useState<string | null>(null);
  const submit = async () => {
    if (rate.isPending) return;
    if (!score) {
      setError('Choose a score from 1 to 5.');
      return;
    }
    setError(null);
    try {
      await rate.mutateAsync({ vendorId: booking.listing.vendorId, bookingId: booking.id, rating: Number(score) });
      onClose();
    } catch (e) {
      setError(describeApiError(e).message);
    }
  };
  return (
    <FormSheet title="Rate the seller" cta="Save" busy={rate.isPending} error={error} onClose={onClose} onSubmit={() => void submit()}>
      <Text style={s.title}>{sellerLabel(booking.listing.vendor)}</Text>
      <Text style={s.meta}>{booking.listing.name}</Text>
      <ChipPicker label="How was this booking?" options={SCORES} value={score} onChange={setScore} format={(v) => SCORE_LABEL[v]} />
      <Text style={s.meta}>Everyone sees the seller&apos;s average score. Your name is not shown with it, and you can change your rating later.</Text>
    </FormSheet>
  );
}

const s = StyleSheet.create({
  title: { fontSize: fontSize.base, fontWeight: '700', color: colors.gray900 },
  badges: { flexDirection: 'row', gap: 6, marginTop: spacing.sm, flexWrap: 'wrap' },
  foot: { flexDirection: 'row', justifyContent: 'space-between', marginTop: spacing.md },
  amount: { fontSize: fontSize.base, fontWeight: '700', color: colors.brand600 },
  meta: { fontSize: fontSize.xs, color: colors.gray500 },
  cancel: { marginTop: spacing.md, alignSelf: 'flex-start' },
  rateText: { color: colors.brand600, fontWeight: '600', fontSize: fontSize.sm },
  cancelText: { color: colors.red600, fontWeight: '600', fontSize: fontSize.sm },
});
