import { useEffect, useMemo, useState } from 'react';
import { FlatList, Pressable, RefreshControl, StyleSheet, View } from 'react-native';
import { useRouter } from 'expo-router';
import {
  Bed, Bus, FileCheck2, Home, Package, Search, ShoppingBag, Star,
} from 'lucide-react-native';
import { GreenHeader, CategoryTile, MediaPanel, SectionHeader, CATEGORY_PHOTO } from '@/components/brand';
import { usePagedList } from '@/hooks/use-api';
import { ListState, RequireModule, useRefresh } from '@/components/States';
import { PagedFooter, useDebounced } from '@/components/ListControls';
import { marketCategoryOf, marketFiltersLocally, marketListingParams, type MarketCategory } from '@/lib/pure/lists';
import { sellerOrganization, sellerScore } from '@/lib/pure/payments';
import { colors, font, fontSize, radius, spacing, shadow } from '@/lib/theme';
import { Text, TextInput } from '@/components/Type';

type Cat = MarketCategory;
const CAT_TONE: Record<Exclude<Cat, 'all'>, 'green' | 'emerald' | 'navy' | 'gold'> = {
  hotels: 'green', transport: 'emerald', visa: 'navy', packages: 'gold',
};
function catIcon(cat: Exclude<Cat, 'all'>, color: string, size = 28) {
  if (cat === 'hotels') return <Bed color={color} size={size} />;
  if (cat === 'transport') return <Bus color={color} size={size} />;
  if (cat === 'visa') return <FileCheck2 color={color} size={size} />;
  return <Package color={color} size={size} />;
}
const fmtSar = (cents?: number | null) =>
  cents != null && Number(cents) > 0 ? `SAR ${Math.round(Number(cents) / 100).toLocaleString()}` : 'On request';
const UNIT: Record<string, string> = { PER_PERSON: '/person', PER_NIGHT: '/night', PER_TRIP: '/trip', PER_GROUP: '/group' };

export default function MarketRoute() {
  return <RequireModule module="marketplace"><MarketScreen /></RequireModule>;
}

function MarketScreen() {
  const router = useRouter();
  const [cat, setCat] = useState<Cat>('all');
  const [q, setQ] = useState('');

  // SAME endpoint the web marketplace uses → identical listings on both platforms.
  // The server searches every listing and pages the result, so nothing past the first page is missed.
  const typed = useDebounced(q);
  const listings = usePagedList(['marketplace', 'listings'], '/marketplace/listings', marketListingParams(cat, typed));
  const items: any[] = listings.items;
  const { refreshing, onRefresh } = useRefresh(listings);
  const localFilter = marketFiltersLocally(cat);

  const services = useMemo(() => {
    const mapped = items.map((l: any) => {
      const c = marketCategoryOf(l.type ?? l.category);
      const priceCents = l.priceCents;
      const unit = Number(priceCents) > 0 ? UNIT[l.pricingModel] ?? '' : '';
      return {
        id: l.id,
        title: l.name ?? 'Listing',
        sub: `${l.attributes?.city ?? l.city ?? 'Saudi Arabia'}${l.starRating ? ` · ${l.starRating}★` : ''}`,
        price: fmtSar(priceCents), unit,
        rating: sellerScore(l.vendor),
        seller: l.vendor?.name ?? null,
        organization: sellerOrganization(l.vendor),
        cat: c, tone: CAT_TONE[c],

        image: Array.isArray(l.imageUrls) ? l.imageUrls[0] : undefined,
        raw: l,
      };
    });
    // Hotels, transport and visa are filtered by the server; "Packages" spans several API categories.
    return localFilter ? mapped.filter((s) => s.cat === cat) : mapped;
  }, [items, cat, localFilter]);

  // "Packages" is filtered here, so a page can hold none: keep loading until one shows or the list ends.
  const { hasNextPage, isFetching, isFetchNextPageError, fetchNextPage } = listings;
  const seeking = localFilter && services.length === 0 && !!hasNextPage && !isFetchNextPageError;
  useEffect(() => {
    if (seeking && !isFetching) void fetchNextPage();
  }, [seeking, isFetching, fetchNextPage]);

  // Only the id travels in the route; the detail screen reads the listing (and its price) from the server.
  const openService = (svc: any) => {
    router.push({ pathname: '/listing/[id]', params: { id: svc.id } } as any);
  };

  return (
    <View style={{ flex: 1, backgroundColor: colors.gray50 }}>
      <GreenHeader title="Marketplace" right={<Home color={colors.white} size={20} />} />

      <FlatList
        data={services}
        keyExtractor={(s) => s.id}
        numColumns={2}
        columnWrapperStyle={{ gap: spacing.md, paddingHorizontal: spacing.lg }}
        contentContainerStyle={{ paddingBottom: 120, gap: spacing.md }}
        ListHeaderComponent={
          <View style={{ gap: spacing.lg, paddingHorizontal: spacing.lg, paddingTop: spacing.lg, marginBottom: spacing.xs }}>
            <View style={s.search}>
              <Search color={colors.gray400} size={18} />
              <TextInput value={q} onChangeText={setQ} placeholder="Search services…"
                placeholderTextColor={colors.gray400} style={s.searchInput} autoCapitalize="none" autoCorrect={false}
                returnKeyType="search" clearButtonMode="while-editing" accessibilityLabel="Search services" />
            </View>
            <View style={{ flexDirection: 'row', gap: spacing.sm }}>
              <CategoryTile label="Hotels"    tone="green"   active={cat === 'hotels'}    onPress={() => setCat(cat === 'hotels' ? 'all' : 'hotels')}       icon={catIcon('hotels', colors.brand500, 26)} />
              <CategoryTile label="Transport" tone="emerald" active={cat === 'transport'} onPress={() => setCat(cat === 'transport' ? 'all' : 'transport')} icon={catIcon('transport', colors.emerald, 26)} />
              <CategoryTile label="Visa"      tone="navy"    active={cat === 'visa'}      onPress={() => setCat(cat === 'visa' ? 'all' : 'visa')}           icon={catIcon('visa', colors.navy, 26)} />
              <CategoryTile label="Packages"  tone="gold"    active={cat === 'packages'}  onPress={() => setCat(cat === 'packages' ? 'all' : 'packages')}   icon={catIcon('packages', colors.gold600, 26)} />
            </View>
            <SectionHeader title={cat === 'all' ? 'Featured Services' : cat[0].toUpperCase() + cat.slice(1)} action={localFilter || typeof listings.total !== 'number' ? `${services.length}${hasNextPage ? '+' : ''}` : `${listings.total}`} />
          </View>
        }
        renderItem={({ item }) => (
          <Pressable accessibilityRole="button" style={s.card} onPress={() => openService(item)}>
            <MediaPanel
              tone={item.tone} height={104}
              image={item.image ?? CATEGORY_PHOTO[item.cat]}
              icon={catIcon(item.cat, colors.white, 30)}
              style={{ borderTopLeftRadius: radius.lg, borderTopRightRadius: radius.lg }}
            />
            <View style={{ padding: spacing.md, gap: 4 }}>
              <Text style={s.cardTitle} numberOfLines={1}>{item.title}</Text>
              <Text style={s.cardSub} numberOfLines={1}>{item.sub}</Text>
              {item.seller ? <Text style={s.cardSub} numberOfLines={1}>{item.seller}</Text> : null}
              {item.organization ? <Text style={s.cardSub} numberOfLines={2}>Organization: {item.organization}</Text> : null}
              <View style={s.cardFoot}>
                <Text style={s.price}>{item.price}<Text style={s.unit}>{item.unit}</Text></Text>
                {item.rating != null ? (
                  <View style={s.rating}>
                    <Star color={colors.gold500} fill={colors.gold500} size={11} />
                    <Text style={s.ratingText}>{Number(item.rating).toFixed(1)}</Text>
                  </View>
                ) : null}
              </View>
            </View>
          </Pressable>
        )}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} />}
        keyboardShouldPersistTaps="handled"
        ListFooterComponent={
          <PagedFooter loaded={items.length} total={localFilter ? undefined : listings.total} hasMore={!!listings.hasNextPage} loading={listings.isFetchingNextPage} failed={listings.isFetchNextPageError} onMore={() => void listings.fetchNextPage()} />
        }
        ListEmptyComponent={
          <View style={{ paddingHorizontal: spacing.lg }}>
            <ListState query={seeking ? { ...listings, isLoading: true } : listings} empty={{ icon: <ShoppingBag color={colors.gray300} size={40} />, title: q || cat !== 'all' ? 'No matching services' : 'No services listed yet' }} />
          </View>
        }
      />
    </View>
  );
}

const s = StyleSheet.create({
  search: {
    flexDirection: 'row', alignItems: 'center', gap: spacing.sm,
    backgroundColor: colors.white, borderRadius: radius.lg, paddingHorizontal: spacing.md,
    borderWidth: 1, borderColor: colors.gray100, ...shadow.card,
  },
  searchInput: { flex: 1, paddingVertical: 13, fontSize: fontSize.sm, color: colors.gray900, fontFamily: font.body },
  card: {
    flex: 1, backgroundColor: colors.white, borderRadius: radius.lg, overflow: 'hidden',
    borderWidth: 1, borderColor: colors.gray100, ...shadow.card,
  },
  cardTitle: { fontSize: fontSize.sm, fontFamily: font.headingSemi, color: colors.gray900 },
  cardSub: { fontSize: 11, color: colors.gray500, fontFamily: font.body },
  cardFoot: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: 4 },
  price: { fontSize: fontSize.sm, color: colors.brand500, fontFamily: font.heading },
  unit: { fontSize: 10, color: colors.gray400, fontFamily: font.body },
  rating: { flexDirection: 'row', alignItems: 'center', gap: 2 },
  ratingText: { fontSize: 11, color: colors.gray600, fontFamily: font.bodyMedium },
});
