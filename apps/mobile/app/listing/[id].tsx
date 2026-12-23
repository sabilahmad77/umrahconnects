import { useLocalSearchParams, useRouter } from 'expo-router';
import { useState } from 'react';
import { Image, RefreshControl, ScrollView, StyleSheet, useWindowDimensions, View } from 'react-native';
import { DetailRow, SmallButton, TabChips } from '@/components/Actions';
import { type BuyerAsk, BuyerSheet, MyInquiries } from '@/components/market/Buyer';
import { ListingForm } from '@/components/market/ListingForm';
import { Inquiries, ListingMoves, ListingStatus, Quotes } from '@/components/market/Seller';
import { ErrorState, RequireModule, useRefresh } from '@/components/States';
import { Text } from '@/components/Type';
import { Button, Card, Skeleton, StatusBadge } from '@/components/UI';
import { useListing } from '@/hooks/use-api';
import { useAuthStore } from '@/lib/auth-store';
import { canOpen, hasCapability } from '@/lib/pure/access';
import { countLabel } from '@/lib/pure/lists';
import { isBookable, LISTING_CATEGORIES, listingFacts, listingPrice } from '@/lib/pure/listings';
import { sellerLabel, sellerScore } from '@/lib/pure/payments';
import { colors, fontSize, page, radius, spacing } from '@/lib/theme';

export default function ListingRoute() {
  return <RequireModule module="marketplace"><ListingDetail /></RequireModule>;
}

/** One listing: buyers can book, ask or request a quote; the organization that owns it manages it. */
function ListingDetail() {
  const router = useRouter();
  const { id } = useLocalSearchParams<{ id: string }>();
  const profile = useAuthStore((st) => st.profile);
  const listing = useListing(typeof id === 'string' ? id : undefined);
  const { refreshing, onRefresh } = useRefresh(listing);
  const [ask, setAsk] = useState<BuyerAsk | null>(null);
  const [editing, setEditing] = useState(false);
  const [tab, setTab] = useState<'inquiries' | 'quotes'>('inquiries');

  const l = listing.data;
  const canManage = hasCapability(profile, 'marketplace:listing:manage');
  const bookable = !!l && isBookable(l);

  return (
    <ScrollView
      keyboardShouldPersistTaps="handled"
      style={{ backgroundColor: colors.gray50 }}
      contentContainerStyle={{ ...page, padding: spacing.lg, gap: spacing.md, paddingBottom: spacing['3xl'] }}
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} />}
    >
      {listing.isLoading ? (
        <View style={{ gap: spacing.md }}>{[0, 1].map((i) => <Skeleton key={i} h={140} style={{ borderRadius: radius.xl }} />)}</View>
      ) : !l ? (
        <ErrorState error={listing.error} onRetry={() => void listing.refetch()} />
      ) : (
        <>
          <Photos listing={l} />
          <Card>
            <Text style={s.title}>{l.name}</Text>
            {l.vendor?.name ? <Text style={s.vendor}>{sellerLabel(l.vendor)}{l.vendor.verified ? ' · verified' : ''}{sellerScore(l.vendor) !== null ? ` · rated ${sellerScore(l.vendor)?.toFixed(1)} out of 5 (${countLabel(l.vendor.ratingCount, 'completed booking')})` : ''}</Text> : null}
            <View style={s.badges}>
              <StatusBadge label={LISTING_CATEGORIES[l.type] ?? 'Package / other'} tone="brand" />
              {l.city ? <StatusBadge label={l.city} tone="gray" /> : null}
              {l.isOwner ? <ListingStatus listing={l} /> : null}
            </View>
            <Text style={s.price}>{listingPrice(l)}</Text>
            <Text style={s.body}>{l.description || 'The seller has not added a description.'}</Text>
            {listingFacts(l).map((f) => <DetailRow key={f.label} label={f.label} value={f.value} />)}
          </Card>

          {l.isOwner ? (
            <>
              <Card style={{ gap: spacing.md }}>
                <Text style={s.section}>{l.status === 'PUBLISHED' && l.moderationStatus !== 'TAKEN_DOWN' ? 'Travelers can see this listing' : 'Travelers cannot see this listing'}</Text>
                {canManage ? (
                  <>
                    <ListingMoves listing={l} />
                    <View style={s.badges}>
                      <SmallButton title="Edit listing" tone="quiet" onPress={() => setEditing(true)} />
                      <SmallButton title={countLabel(l._count?.bookings, 'booking')} label="Bookings received" tone="quiet" onPress={() => router.push('/received-bookings')} />
                    </View>
                  </>
                ) : null}
              </Card>
              {canManage ? (
                <>
                  <TabChips tabs={[{ key: 'inquiries', label: `Inquiries (${l._count?.inquiries ?? 0})` }, { key: 'quotes', label: `Quotes (${l._count?.quotes ?? 0})` }]} value={tab} onChange={setTab} />
                  {tab === 'inquiries' ? <Inquiries listingId={l.id} /> : <Quotes incoming listingId={l.id} />}
                </>
              ) : null}
            </>
          ) : (
            <Card style={{ gap: spacing.sm }}>
              {bookable ? <Button title="Request a booking" onPress={() => setAsk('book')} /> : <Text style={s.note}>The seller confirms this price. Send an inquiry to book.</Text>}
              <Button title="Send an inquiry" variant={bookable ? 'secondary' : 'primary'} onPress={() => setAsk('inquire')} />
              {canManage ? <Button title="Request a quote" variant="secondary" onPress={() => setAsk('quote')} /> : null}
              <MyInquiries listingId={l.id} />
            </Card>
          )}
          {ask ? <BuyerSheet ask={ask} listing={l} canSeeBookings={canOpen(profile, 'myBookings')} onClose={() => setAsk(null)} /> : null}
          {editing ? <ListingForm listing={l} onClose={() => setEditing(false)} /> : null}
        </>
      )}
    </ScrollView>
  );
}

function Photos({ listing }: { listing: any }) {
  const { width } = useWindowDimensions();
  const urls: string[] = Array.isArray(listing.imageUrls) ? listing.imageUrls : [];
  if (!urls.length) return null;
  const size = Math.min(width - spacing.lg * 2, 480) * (urls.length > 1 ? 0.88 : 1);
  return (
    <ScrollView horizontal keyboardShouldPersistTaps="handled" showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: spacing.sm }}>
      {urls.map((uri, i) => (
        <Image key={uri} source={{ uri }} resizeMode="cover" accessibilityLabel={`Photo ${i + 1} of ${urls.length}`}
          style={{ width: size, height: size * 0.6, borderRadius: radius.xl, backgroundColor: colors.gray100 }} />
      ))}
    </ScrollView>
  );
}

const s = StyleSheet.create({
  title: { fontSize: fontSize.lg, fontWeight: '700', color: colors.gray900 },
  vendor: { fontSize: fontSize.sm, color: colors.gray500, marginTop: 2 },
  badges: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: spacing.sm },
  body: { fontSize: fontSize.sm, color: colors.gray700, lineHeight: 20, marginVertical: spacing.md },
  price: { fontSize: fontSize.lg, fontWeight: '700', color: colors.brand600, marginTop: spacing.md },
  section: { fontSize: fontSize.base, fontWeight: '700', color: colors.gray800 },
  note: { fontSize: fontSize.sm, color: colors.gray600, lineHeight: 20 },
});
