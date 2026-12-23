import { useState } from 'react';
import { ActivityIndicator, FlatList, Pressable, RefreshControl, ScrollView, StyleSheet, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { Store } from 'lucide-react-native';
import { SmallButton, TabChips } from '@/components/Actions';
import { FilterChips, PagedFooter, SearchField, useDebounced } from '@/components/ListControls';
import { ListingForm } from '@/components/market/ListingForm';
import { ListingMoves, ListingStatus, Quotes, SellerProfileSheet } from '@/components/market/Seller';
import { ErrorState, ListState, RequireModule, useRefresh } from '@/components/States';
import { Text } from '@/components/Type';
import { Card, StatusBadge } from '@/components/UI';
import { useApiGet, usePagedList } from '@/hooks/use-api';
import { countLabel, searchParam } from '@/lib/pure/lists';
import { LISTING_STATUS, listingPrice } from '@/lib/pure/listings';
import { colors, font, fontSize, page, spacing } from '@/lib/theme';

type Tab = 'listings' | 'received' | 'requested';
const TABS: readonly { key: Tab; label: string }[] = [
  { key: 'listings', label: 'My listings' }, { key: 'received', label: 'Quotes received' }, { key: 'requested', label: 'Quotes requested' },
];

export default function MyListingsRoute() {
  return <RequireModule module="myListings"><MyListings /></RequireModule>;
}

function MyListings() {
  // A quote notice opens its own tab.
  const { tab: asked } = useLocalSearchParams<{ tab?: string }>();
  const [tab, setTab] = useState<Tab>(TABS.find((t) => t.key === asked)?.key ?? 'listings');
  const received = useApiGet('/marketplace/quotes/incoming', undefined, tab === 'received');
  const requested = useApiGet('/marketplace/quotes', undefined, tab === 'requested');
  const { refreshing, onRefresh } = useRefresh(tab === 'received' ? received : requested);
  return (
    <View style={{ flex: 1, backgroundColor: colors.gray50 }}>
      <View style={s.tabs}><TabChips tabs={TABS} value={tab} onChange={setTab} /></View>
      {tab === 'listings' ? <Listings /> : (
        <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ ...page, padding: spacing.lg, paddingBottom: 60 }} refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} />}>
          <Quotes key={tab} incoming={tab === 'received'} />
        </ScrollView>
      )}
    </View>
  );
}

function Listings() {
  const router = useRouter();
  const [status, setStatus] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [sheet, setSheet] = useState<'listing' | 'profile' | null>(null);
  const query = searchParam(useDebounced(search));
  const vendors = useApiGet<any[]>('/marketplace/vendors/mine/all');
  const listings = usePagedList(['marketplace', 'listings', 'mine'], '/marketplace/listings/mine', { status: status ?? undefined, search: query }, { limit: 20, enabled: !!vendors.data?.length });
  const { refreshing, onRefresh } = useRefresh(vendors, listings);
  const open = (id: string) => router.push({ pathname: '/listing/[id]', params: { id } });
  const profileSheet = sheet === 'profile' ? <SellerProfileSheet onClose={() => setSheet(null)} /> : null;

  if (vendors.isLoading) return <ActivityIndicator color={colors.brand500} style={{ marginTop: spacing['2xl'] }} />;
  if (!vendors.data) return <ErrorState error={vendors.error} onRetry={() => void vendors.refetch()} />;
  if (!vendors.data.length) {
    return (
      <View style={{ padding: spacing.lg }}>
        <Card style={{ gap: spacing.md }}>
          <Text style={s.name}>Set up your seller profile</Text>
          <Text style={s.meta}>Travelers see this name on your listings. You need one before you can list services.</Text>
          <SmallButton title="Create seller profile" onPress={() => setSheet('profile')} />
        </Card>
        {profileSheet}
      </View>
    );
  }
  return (
    <>
      <FlatList
        contentContainerStyle={{ ...page, padding: spacing.lg, gap: spacing.sm, paddingBottom: 60 }}
        data={listings.items as any[]}
        keyExtractor={(l) => l.id}
        keyboardShouldPersistTaps="handled"
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} />}
        ListHeaderComponent={
          <View style={{ gap: spacing.md, marginBottom: spacing.sm }}>
            <Card style={{ gap: spacing.sm }}>
              <Text style={s.meta}>Selling as</Text>
              {vendors.data.map((v) => <View key={v.id} style={s.head}><Text style={s.name}>{v.name}</Text><StatusBadge label={v.verified ? 'Verified' : 'Verification pending'} tone={v.verified ? 'green' : 'gray'} /></View>)}
              <View style={s.head}>
                <SmallButton title="Add profile" tone="quiet" onPress={() => setSheet('profile')} />
                <SmallButton title="New listing" onPress={() => setSheet('listing')} />
              </View>
            </Card>
            <SearchField value={search} onChangeText={setSearch} placeholder="Search my listings" />
            <FilterChips options={Object.keys(LISTING_STATUS)} value={status} onChange={setStatus} />
          </View>
        }
        renderItem={({ item: l }) => (
          <Card style={{ gap: 4 }}>
            <Pressable onPress={() => open(l.id)} accessibilityRole="button" accessibilityLabel={`Open ${l.name}`}>
              <View style={s.head}><Text style={[s.name, { color: colors.brand600 }]}>{l.name}</Text><ListingStatus listing={l} /></View>
              <Text style={s.meta}>{[listingPrice(l), l.vendor?.name].filter(Boolean).join(' · ')}</Text>
              <Text style={s.meta}>{[countLabel(l._count?.inquiries, 'inquiry', 'inquiries'), countLabel(l._count?.quotes, 'quote'), countLabel(l._count?.bookings, 'booking')].join(' · ')}</Text>
            </Pressable>
            <ListingMoves listing={l} />
          </Card>
        )}
        ListEmptyComponent={<ListState query={listings} empty={{ icon: <Store color={colors.gray300} size={40} />, title: status || query ? 'No listings match this filter' : 'You have not created any listings yet' }} />}
        ListFooterComponent={<PagedFooter loaded={listings.items.length} total={listings.total} hasMore={!!listings.hasNextPage} loading={listings.isFetchingNextPage} failed={listings.isFetchNextPageError} onMore={() => void listings.fetchNextPage()} />}
      />
      {sheet === 'listing' ? <ListingForm vendors={vendors.data} onClose={() => setSheet(null)} onSaved={(l) => { if (l?.id) open(l.id); }} /> : null}
      {profileSheet}
    </>
  );
}

const s = StyleSheet.create({
  tabs: { paddingHorizontal: spacing.lg, paddingTop: spacing.md },
  head: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: spacing.sm },
  name: { flexShrink: 1, fontSize: fontSize.sm, fontFamily: font.headingSemi, color: colors.gray900 },
  meta: { fontSize: fontSize.xs, color: colors.gray500, lineHeight: 17 },
});
