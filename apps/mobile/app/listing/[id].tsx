import { useLocalSearchParams, useRouter } from 'expo-router';
import { useRef, useState } from 'react';
import { Alert, RefreshControl, StyleSheet, View } from 'react-native';
import { Card, Skeleton, StatusBadge } from '@/components/UI';
import { ErrorState, RequireModule, useRefresh } from '@/components/States';
import { PrimaryButton } from '@/components/brand';
import { useListing, useRequestListingBooking } from '@/hooks/use-api';
import { describeApiError } from '@/lib/api';
import { useAuthStore } from '@/lib/auth-store';
import { workspaceKind } from '@/lib/pure/access';
import { isDirectlyBookable, sellerScore } from '@/lib/pure/payments';
import { colors, fmtSAR, fontSize, radius, spacing } from '@/lib/theme';
import { FormScreen, FormScroll } from '@/components/Keyboard';
import { Text, TextInput } from '@/components/Type';

const MODEL_LABEL: Record<string, string> = {
  PER_PERSON: 'per person', PER_GROUP: 'per group', PER_NIGHT: 'per night', PER_TRIP: 'per trip', FLAT: 'flat price',
};

export default function ListingRoute() {
  return <RequireModule module="marketplace"><ListingDetail /></RequireModule>;
}

/**
 * A marketplace listing. A traveler can request a booking: the server checks the
 * listing, decides the total and returns the booking, which is the only thing
 * shown afterwards. Nothing here computes prices or claims a payment.
 */
function ListingDetail() {
  const router = useRouter();
  const { id } = useLocalSearchParams<{ id: string }>();
  const profile = useAuthStore((s) => s.profile);
  const listing = useListing(typeof id === 'string' ? id : undefined);
  const request = useRequestListingBooking();
  const { refreshing, onRefresh } = useRefresh(listing);
  const [startDate, setStartDate] = useState('');
  const [partySize, setPartySize] = useState('1');
  const [notes, setNotes] = useState('');

  const l = listing.data;
  const isTraveler = !!profile && workspaceKind(profile) === 'traveler';
  const bookable = !!l && isDirectlyBookable(l) && !l.isOwner;

  // A second tap before the first answer must not send a second request; a retry of the
  // same request reuses its key so the server answers it once.
  const inFlight = useRef(false);
  const attempt = useRef<{ body: string; key: string } | null>(null);

  const submit = async () => {
    if (inFlight.current) return;
    const size = Number(partySize);
    if (!Number.isInteger(size) || size < 1) return Alert.alert('Party size', 'Enter how many people (1 or more).');
    if (startDate && !/^\d{4}-\d{2}-\d{2}$/.test(startDate)) return Alert.alert('Date', 'Use the format YYYY-MM-DD.');
    const vars = { listingId: l.id, partySize: size, startDate: startDate || undefined, notes: notes.trim() || undefined };
    const body = JSON.stringify(vars);
    if (attempt.current?.body !== body) {
      attempt.current = { body, key: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}${Math.random().toString(36).slice(2)}` };
    }
    inFlight.current = true;
    try {
      const booking = await request.mutateAsync({ ...vars, idempotencyKey: attempt.current.key });
      attempt.current = null;
      // Show exactly what the server recorded.
      Alert.alert(
        'Booking requested',
        `Status: ${booking?.status ?? 'PENDING'} · Payment: ${booking?.paymentStatus ?? 'UNPAID'}\nTotal set by the provider: ${fmtSAR(Number(booking?.totalAmountCents))}`,
        [{ text: 'View my bookings', onPress: () => router.replace('/my-bookings' as any) }, { text: 'OK' }],
      );
    } catch (err) {
      Alert.alert('Could not request this booking', describeApiError(err).message);
    } finally {
      inFlight.current = false;
    }
  };

  return (
    <FormScreen>
      <FormScroll
        style={{ backgroundColor: colors.gray50 }}
        contentContainerStyle={{ padding: spacing.lg, gap: spacing.md, paddingBottom: spacing['3xl'] }}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} />}
      >
        {listing.isLoading ? (
          <View style={{ gap: spacing.md }}>{[0, 1].map((i) => <Skeleton key={i} h={140} style={{ borderRadius: radius.xl }} />)}</View>
        ) : listing.isError ? (
          <ErrorState error={listing.error} onRetry={() => void listing.refetch()} />
        ) : l ? (
          <>
            <Card>
              <Text style={s.title}>{l.name}</Text>
              {l.vendor?.name ? <Text style={s.vendor}>Seller: {l.vendor.name}</Text> : null}
              {l.vendor?.organizationName ? <Text style={s.vendor}>Organization: {l.vendor.organizationName}</Text> : null}
              {sellerScore(l.vendor) !== null ? (
                <Text style={s.vendor}>
                  Rated {sellerScore(l.vendor)?.toFixed(1)} out of 5 from {l.vendor.ratingCount} completed {l.vendor.ratingCount === 1 ? 'booking' : 'bookings'}
                </Text>
              ) : null}
              <View style={{ flexDirection: 'row', gap: 6, marginTop: spacing.sm }}>
                <StatusBadge label={String(l.type ?? '').replace(/_/g, ' ')} tone="brand" />
                {l.attributes?.city || l.city ? <StatusBadge label={l.attributes?.city ?? l.city} tone="gray" /> : null}
              </View>
              {l.description ? <Text style={s.body}>{l.description}</Text> : null}
              <Text style={s.price}>
                {Number(l.priceCents) > 0 ? `${fmtSAR(Number(l.priceCents))} ${MODEL_LABEL[l.pricingModel] ?? ''}` : 'Price on request'}
              </Text>
            </Card>

            {isTraveler && bookable ? (
              <Card style={{ gap: spacing.sm }}>
                <Text style={s.section}>Request a booking</Text>
                <Text style={s.label}>Start date (optional, YYYY-MM-DD)</Text>
                <TextInput accessibilityLabel="Start date, year-month-day" value={startDate} keyboardType="numbers-and-punctuation" onChangeText={setStartDate} placeholder="2027-01-15" placeholderTextColor={colors.gray400} style={s.input} autoCapitalize="none" />
                <Text style={s.label}>Number of people</Text>
                <TextInput accessibilityLabel="Number of people" value={partySize} onChangeText={setPartySize} keyboardType="number-pad" style={s.input} />
                <Text style={s.label}>Notes for the provider (optional)</Text>
                <TextInput accessibilityLabel="Notes for the provider (optional)" value={notes} onChangeText={setNotes} multiline style={[s.input, { minHeight: 70, textAlignVertical: 'top' }]} />
                <Text style={s.note}>The provider&apos;s server calculates the total. You are not charged now; payment is completed online after the provider confirms.</Text>
                <PrimaryButton title="Request booking" loading={request.isPending} onPress={submit} />
              </Card>
            ) : (
              <Card>
                <Text style={s.note}>
                  {l.isOwner
                    ? 'This is your organization’s listing. Manage it on the web.'
                    : !isTraveler
                      ? 'Organizations request and quote services from the web workspace.'
                      : 'This service cannot be booked directly. Send an inquiry from the Umrah Connect website to get a quote.'}
                </Text>
              </Card>
            )}
          </>
        ) : null}
      </FormScroll>
    </FormScreen>
  );
}

const s = StyleSheet.create({
  title: { fontSize: fontSize.lg, fontWeight: '700', color: colors.gray900 },
  vendor: { fontSize: fontSize.sm, color: colors.gray500, marginTop: 2 },
  body: { fontSize: fontSize.sm, color: colors.gray700, lineHeight: 20, marginTop: spacing.md },
  price: { fontSize: fontSize.lg, fontWeight: '700', color: colors.brand600, marginTop: spacing.md },
  section: { fontSize: fontSize.base, fontWeight: '700', color: colors.gray800 },
  label: { fontSize: 12, fontWeight: '600', color: colors.gray600 },
  input: { backgroundColor: colors.white, borderRadius: radius.lg, borderWidth: 1, borderColor: colors.gray200, paddingHorizontal: spacing.md, paddingVertical: 12, fontSize: fontSize.sm, color: colors.gray900 },
  note: { fontSize: 12, color: colors.gray500, lineHeight: 18 },
});
