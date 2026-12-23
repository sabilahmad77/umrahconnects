import { useState } from 'react';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { Pressable, RefreshControl, ScrollView, StyleSheet, View } from 'react-native';
import { Card, Skeleton, StatusBadge } from '@/components/UI';
import { ErrorState, RequireModule, useRefresh } from '@/components/States';
import { PayOnWebsite } from '@/components/PayOnWebsite';
import { SmallButton } from '@/components/Actions';
import { AddTravelerForm, BookingActions, RemoveTraveler } from '@/components/ops/BookingForms';
import { travelerName } from '@/components/ops/pickers';
import { useBooking, useBookingInvoices, usePilgrim } from '@/hooks/use-api';
import { useAuthStore } from '@/lib/auth-store';
import { hasCapability } from '@/lib/pure/access';
import { bookingHasBalance, bookingPayUrl, formatMoney, outstandingCents } from '@/lib/pure/payments';
import { colors, fontSize, page, radius, spacing } from '@/lib/theme';
import { BOOKING_STATUS_TONE } from '../(tabs)/bookings';
import { Text } from '@/components/Type';

const date = (v?: string | null) => (v ? new Date(v).toLocaleDateString() : '—');

export default function BookingDetailRoute() {
  return <RequireModule module="bookings"><BookingDetail /></RequireModule>;
}

/**
 * Booking detail; every figure is the server's (GET /bookings/:id). Money is taken on the booking's
 * invoice: recorded by hand there, or by card on the website.
 */
function BookingDetail() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const profile = useAuthStore((st) => st.profile);
  const canCollect = hasCapability(profile, 'finance:payment:process');
  const canUpdate = hasCapability(profile, 'booking:booking:update');
  const canInvoices = hasCapability(profile, 'finance:invoice:read');
  const canTravelers = hasCapability(profile, 'crm:pilgrim:read');
  const router = useRouter();
  const [adding, setAdding] = useState(false);
  const openInvoice = (invoiceId: string) => router.push({ pathname: '/invoice/[id]', params: { id: invoiceId } } as any);
  const booking = useBooking(typeof id === 'string' ? id : undefined);
  const invoices = useBookingInvoices(typeof id === 'string' ? id : undefined, canInvoices);
  const { refreshing, onRefresh } = useRefresh(booking, ...(canInvoices ? [invoices] : []));
  const b = booking.data;
  const live: any[] = (invoices.data?.items ?? []).filter((i: any) => !['VOID', 'CANCELLED'].includes(i.status));
  const travelers: any[] = Array.isArray(b?.pilgrims) ? b.pilgrims : [];
  const balance = b ? outstandingCents(b.totalAmountCents, b.paidAmountCents) : null;

  return (
    <ScrollView
      keyboardShouldPersistTaps="handled"
      style={{ backgroundColor: colors.gray50 }}
      contentContainerStyle={{ ...page, padding: spacing.lg, gap: spacing.md, paddingBottom: spacing['3xl'] }}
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
            <BookingActions booking={b} hasInvoice={live.length > 0 || (canInvoices && !invoices.isSuccess)} onInvoice={openInvoice} />
          </Card>
          <Card>
            <Text style={s.section}>Amounts</Text>
            <Row label="Total" value={formatMoney(b.totalAmountCents, b.currency)} />
            <Row label="Discount" value={formatMoney(b.discountCents, b.currency)} />
            <Row label="Tax" value={formatMoney(b.taxCents, b.currency)} />
            <Row label="Paid" value={formatMoney(b.paidAmountCents, b.currency)} />
            <Row label="Balance" value={balance === null ? '—' : formatMoney(balance, b.currency)} />
            <Text style={s.note}>Payments are recorded on the booking&apos;s invoice. The paid amount and paid status follow from it.</Text>
          </Card>
          {live.length > 0 ? (
            <Card>
              <Text style={s.section}>Invoices ({live.length})</Text>
              {live.map((inv) => (
                <Pressable key={inv.id} onPress={() => openInvoice(inv.id)} style={s.item} accessibilityRole="button">
                  <Text style={[s.body, { flex: 1 }]}>{inv.invoiceRef ?? 'Invoice'}</Text>
                  <Text style={s.value}>{formatMoney(inv.paidCents, inv.currency)} of {formatMoney(inv.totalCents, inv.currency)}</Text>
                </Pressable>
              ))}
            </Card>
          ) : null}
          {bookingHasBalance(b) ? (
            <Card>
              {canCollect ? (
                <PayOnWebsite
                  url={(web) => bookingPayUrl(web, b, invoices.data?.items ?? [])}
                  onReturn={() => Promise.all([booking.refetch(), invoices.refetch()])}
                  label="Collect payment on the website"
                />
              ) : <Text style={s.body}>Taking this payment needs the payment permission. Ask your finance team.</Text>}
            </Card>
          ) : null}
          <Card>
            <Text style={s.section}>Travelers ({travelers.length})</Text>
            {travelers.length === 0 ? <Text style={s.body}>No travelers on this booking yet.</Text> : travelers.map((t) => <TravelerRow key={t.id} booking={b} pilgrimId={t.pilgrimId} canRead={canTravelers} canUpdate={canUpdate} />)}
            {canUpdate && canTravelers ? <View style={{ alignItems: 'flex-start', marginTop: spacing.md }}><SmallButton title="Add traveler" tone="quiet" onPress={() => setAdding(true)} /></View> : null}
            {adding ? <AddTravelerForm booking={b} onClose={() => setAdding(false)} /> : null}
          </Card>
          {b.notes ? <Card><Text style={s.section}>Notes</Text><Text style={s.body}>{b.notes}</Text></Card> : null}
        </>
      ) : null}
    </ScrollView>
  );
}

/** The booking lists traveler ids only, so each name is read from its record. */
function TravelerRow({ booking, pilgrimId, canRead, canUpdate }: { booking: any; pilgrimId: string; canRead: boolean; canUpdate: boolean }) {
  const router = useRouter();
  const record = usePilgrim(canRead ? pilgrimId : undefined);
  const name = record.data ? travelerName(record.data) : record.isLoading ? 'Loading…' : 'Traveler';
  return (
    <View style={s.item}>
      <Pressable disabled={!canRead} onPress={() => router.push({ pathname: '/pilgrim/[id]', params: { id: pilgrimId } } as any)} style={{ flex: 1 }} accessibilityRole={canRead ? 'button' : undefined}>
        <Text style={s.body}>{name}</Text>
        {record.data?.passportNumber ? <Text style={s.label}>{record.data.passportNumber}</Text> : null}
      </Pressable>
      {canUpdate ? <RemoveTraveler booking={booking} pilgrimId={pilgrimId} name={name} /> : null}
    </View>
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
  item: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, paddingVertical: 10, borderTopWidth: 1, borderTopColor: colors.gray100 },
  note: { fontSize: 12, color: colors.gray400, marginTop: spacing.sm, lineHeight: 17 },
  body: { fontSize: fontSize.sm, color: colors.gray700, lineHeight: 20 },
});
