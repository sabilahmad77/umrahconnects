import { useLocalSearchParams } from 'expo-router';
import { RefreshControl, ScrollView, StyleSheet, Text, View } from 'react-native';
import { Card, Skeleton, StatusBadge } from '@/components/UI';
import { ErrorState, RequireModule, useRefresh } from '@/components/States';
import { useBooking } from '@/hooks/use-api';
import { colors, fmtSAR, fontSize, radius, spacing } from '@/lib/theme';
import { BOOKING_STATUS_TONE } from '../(tabs)/bookings';

const date = (v?: string | null) => (v ? new Date(v).toLocaleDateString() : '—');

export default function BookingDetailRoute() {
  return <RequireModule module="bookings"><BookingDetail /></RequireModule>;
}

/** Read-only booking detail; every figure is the server's (GET /bookings/:id). Changes are made on the web. */
function BookingDetail() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const booking = useBooking(typeof id === 'string' ? id : undefined);
  const { refreshing, onRefresh } = useRefresh(booking);
  const b = booking.data;

  return (
    <ScrollView
      style={{ backgroundColor: colors.gray50 }}
      contentContainerStyle={{ padding: spacing.lg, gap: spacing.md, paddingBottom: spacing['3xl'] }}
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} />}
    >
      {booking.isLoading ? (
        <View style={{ gap: spacing.md }}>{[0, 1, 2].map((i) => <Skeleton key={i} h={110} style={{ borderRadius: radius.xl }} />)}</View>
      ) : booking.isError ? (
        <ErrorState error={booking.error} onRetry={() => void booking.refetch()} />
      ) : b ? (
        <>
          <Card>
            <View style={s.head}>
              <Text style={s.ref}>{b.bookingRef}</Text>
              <StatusBadge label={String(b.status).replace(/_/g, ' ')} tone={BOOKING_STATUS_TONE[b.status] ?? 'gray'} />
            </View>
            <Row label="Package" value={b.package?.name ?? '—'} />
            <Row label="Departure" value={date(b.departureDate)} />
            <Row label="Return" value={date(b.returnDate)} />
            <Row label="Travelers" value={String(Array.isArray(b.pilgrims) ? b.pilgrims.length : '—')} />
            {b.cancellationReason ? <Row label="Cancellation reason" value={b.cancellationReason} /> : null}
          </Card>
          <Card>
            <Text style={s.section}>Amounts</Text>
            <Row label="Total" value={fmtSAR(b.totalAmountCents)} />
            <Row label="Discount" value={fmtSAR(b.discountCents)} />
            <Row label="Tax" value={fmtSAR(b.taxCents)} />
            <Row label="Paid" value={fmtSAR(b.paidAmountCents)} />
            <Row label="Balance" value={typeof b.totalAmountCents === 'number' && typeof b.paidAmountCents === 'number' ? fmtSAR(b.totalAmountCents - b.paidAmountCents) : '—'} />
            <Text style={s.note}>Amounts and payment status come from the server. Record payments and change bookings in the web workspace.</Text>
          </Card>
          {b.notes ? <Card><Text style={s.section}>Notes</Text><Text style={s.body}>{b.notes}</Text></Card> : null}
        </>
      ) : null}
    </ScrollView>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <View style={s.row}>
      <Text style={s.label}>{label}</Text>
      <Text style={s.value} numberOfLines={2}>{value}</Text>
    </View>
  );
}

const s = StyleSheet.create({
  head: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: spacing.sm },
  ref: { fontSize: fontSize.lg, fontWeight: '700', color: colors.gray900 },
  section: { fontSize: fontSize.base, fontWeight: '700', color: colors.gray800, marginBottom: spacing.sm },
  row: { flexDirection: 'row', justifyContent: 'space-between', paddingVertical: 8, borderBottomWidth: 1, borderBottomColor: colors.gray100, gap: spacing.md },
  label: { fontSize: fontSize.sm, color: colors.gray500 },
  value: { fontSize: fontSize.sm, color: colors.gray800, fontWeight: '600', flexShrink: 1, textAlign: 'right' },
  note: { fontSize: 12, color: colors.gray400, marginTop: spacing.sm, lineHeight: 17 },
  body: { fontSize: fontSize.sm, color: colors.gray700, lineHeight: 20 },
});
