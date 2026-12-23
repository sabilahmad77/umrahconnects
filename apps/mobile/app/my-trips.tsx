import { useState } from 'react';
import { Alert, Pressable, RefreshControl, ScrollView, StyleSheet, View } from 'react-native';
import { Plane } from 'lucide-react-native';
import { MyInvoices } from '@/components/MyInvoices';
import { Card, EmptyState, Skeleton, StatusBadge } from '@/components/UI';
import { ErrorState, RequireModule, useRefresh } from '@/components/States';
import { useMyInvoices, useMyTrips, useUnlinkTrip } from '@/hooks/use-api';
import { describeApiError } from '@/lib/api';
import { humanize } from '@/lib/pure/documents';
import { colors, fontSize, page, radius, spacing } from '@/lib/theme';
import { Text } from '@/components/Type';

const date = (v?: string | null) => (v ? new Date(v).toLocaleDateString() : '—');

export default function MyTripsRoute() {
  return <RequireModule module="myTrips"><MyTrips /></RequireModule>;
}

/**
 * What organizations share with a linked traveler (GET /travelers/me/trips). Status only, by
 * the API's design: no passport numbers, prices or documents. Invoices issued to the traveler follow below. Links are made from the invitation
 * emailed to the traveler, which opens on the website.
 */
function MyTrips() {
  const trips = useMyTrips();
  const invoices = useMyInvoices();
  const unlink = useUnlinkTrip();
  const { refreshing, onRefresh } = useRefresh(trips, invoices);
  const [busy, setBusy] = useState<string | null>(null);
  const items = trips.data ?? [];

  const confirmUnlink = (trip: any) => Alert.alert(
    `Stop sharing with ${trip.organization?.name ?? 'this organization'}?`,
    'This trip and its invoices leave your app. The organization keeps its own record, and would need to invite you again.',
    [
      { text: 'Keep', style: 'cancel' },
      {
        text: 'Stop sharing', style: 'destructive',
        onPress: async () => {
          setBusy(trip.linkId);
          try { await unlink.mutateAsync(trip.linkId); }
          catch (e) { Alert.alert('Could not stop sharing', describeApiError(e).message); }
          finally { setBusy(null); }
        },
      },
    ],
  );

  return (
    <ScrollView
      keyboardShouldPersistTaps="handled"
      style={{ backgroundColor: colors.gray50 }}
      contentContainerStyle={{ ...page, padding: spacing.lg, gap: spacing.md, paddingBottom: spacing['3xl'] }}
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} />}
    >
      {trips.isLoading ? <Skeleton h={140} style={{ borderRadius: radius.xl }} />
        : trips.isError ? <ErrorState error={trips.error} onRetry={() => void trips.refetch()} />
        : items.length === 0 ? (
          <EmptyState icon={<Plane color={colors.gray300} size={40} />} title="No shared trips yet" subtitle="When your travel organizer invites you, open the email to link your trip. It then appears here." />
        ) : items.map((trip) => (
          <Card key={trip.linkId}>
            <Text style={s.org}>{trip.organization?.name ?? 'Organization'}</Text>
            <Text style={s.meta}>Traveler: {trip.traveler?.name ?? '—'}{trip.linkedAt ? ` · linked ${date(trip.linkedAt)}` : ''}</Text>

            <Text style={s.section}>Bookings</Text>
            {(trip.bookings ?? []).length === 0 ? <Text style={s.meta}>No bookings shared.</Text> : trip.bookings.map((b: any) => (
              <View key={b.bookingRef} style={s.item}>
                <View style={{ flex: 1 }}>
                  <Text style={s.value}>{b.package?.name ?? b.bookingRef}</Text>
                  <Text style={s.meta}>{b.bookingRef} · {date(b.departureDate)} to {date(b.returnDate)}</Text>
                  {b.group?.name ? <Text style={s.meta}>Group: {b.group.name}</Text> : null}
                </View>
                <StatusBadge label={humanize(b.status)} />
              </View>
            ))}

            <Text style={s.section}>Visas</Text>
            {(trip.visas ?? []).length === 0 ? <Text style={s.meta}>No visa status shared.</Text> : trip.visas.map((v: any, i: number) => (
              <View key={i} style={s.item}>
                <View style={{ flex: 1 }}>
                  <Text style={s.value}>{v.visaType ?? 'Visa'}</Text>
                  <Text style={s.meta}>Updated {date(v.updatedAt)}{v.validUntil ? ` · valid until ${date(v.validUntil)}` : ''}</Text>
                </View>
                <StatusBadge label={humanize(v.status)} />
              </View>
            ))}

            <Pressable onPress={() => confirmUnlink(trip)} disabled={busy === trip.linkId} style={s.unlink} accessibilityRole="button" hitSlop={6}>
              <Text style={s.unlinkText}>{busy === trip.linkId ? 'Stopping…' : 'Stop sharing this trip'}</Text>
            </Pressable>
          </Card>
        ))}
      <MyInvoices list={invoices} />
    </ScrollView>
  );
}

const s = StyleSheet.create({
  org: { fontSize: fontSize.lg, fontWeight: '700', color: colors.gray900 },
  section: { fontSize: fontSize.sm, fontWeight: '700', color: colors.gray700, marginTop: spacing.md, marginBottom: 4 },
  meta: { fontSize: fontSize.xs, color: colors.gray500, marginTop: 2, lineHeight: 17 },
  value: { fontSize: fontSize.sm, color: colors.gray800, fontWeight: '600' },
  item: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, paddingVertical: 8, borderTopWidth: 1, borderTopColor: colors.gray100 },
  unlink: { marginTop: spacing.md, alignSelf: 'flex-start' },
  unlinkText: { fontSize: fontSize.sm, color: colors.red600, fontWeight: '600' },
});
