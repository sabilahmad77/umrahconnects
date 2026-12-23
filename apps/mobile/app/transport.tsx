import { useState } from 'react';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { FlatList, Pressable, RefreshControl, StyleSheet, View } from 'react-native';
import { Bus, ClipboardList, MapPin, Plus, UserCircle } from 'lucide-react-native';
import { SmallButton } from '@/components/Actions';
import { FLEET_NOUN, FleetForm, type FleetKind } from '@/components/ops/FleetForm';
import { Card, StatusBadge } from '@/components/UI';
import { ListState, num, RequireModule, useRefresh } from '@/components/States';
import { ExpiringNotice, PagedFooter, SearchField, useDebounced } from '@/components/ListControls';
import { countLabel, searchParam } from '@/lib/pure/lists';
import { humanize } from '@/lib/pure/documents';
import { licenseWarning, routeSeatsText } from '@/lib/pure/operations';
import { useAuthStore } from '@/lib/auth-store';
import { hasCapability } from '@/lib/pure/access';
import { usePagedList, useTransportStats } from '@/hooks/use-api';
import { testId } from '@/lib/pure/test-id';
import { colors, fontSize, page, radius, spacing } from '@/lib/theme';
import { Text } from '@/components/Type';

type Tab = FleetKind;

const SEARCH_HINT: Record<Tab, string> = {
  vehicles: 'Search plate, name or model…',
  drivers: 'Search name, phone or licence…',
  routes: 'Search route or city…',
};

export default function TransportRoute() {
  return <RequireModule module="transport"><TransportScreen /></RequireModule>;
}

function TransportScreen() {
  const router = useRouter();
  const profile = useAuthStore((st) => st.profile);
  const canManage = hasCapability(profile, 'transport:vehicle:manage');
  const asked = useLocalSearchParams<{ tab?: string; expiring?: string }>();
  const [tab, setTab] = useState<Tab>(asked.tab === 'drivers' ? 'drivers' : 'vehicles');
  const expiring = asked.expiring === '1' && tab === 'drivers';
  const [form, setForm] = useState<{ item?: any } | null>(null);

  const [search, setSearch] = useState('');
  const query = searchParam(useDebounced(search));
  // Each tab is searched and paged by the server; only the open tab loads.
  const vehicles = usePagedList(['transport', 'vehicles'], '/transport/vehicles', { search: query }, { enabled: tab === 'vehicles' });
  const drivers = usePagedList(['transport', 'drivers'], '/transport/drivers', { search: query, expiring: expiring || undefined }, { enabled: tab === 'drivers' });
  const routes = usePagedList(['transport', 'routes'], '/transport/routes', { search: query }, { enabled: tab === 'routes' });
  const stats = useTransportStats();

  const data = tab === 'vehicles' ? vehicles : tab === 'drivers' ? drivers : routes;
  const items: any[] = data.items;
  const { refreshing, onRefresh } = useRefresh(data, stats);

  return (
    <View style={{ flex: 1, backgroundColor: colors.gray50 }}>
      <FlatList
        contentContainerStyle={{ ...page, padding: spacing.lg, paddingBottom: 120 }}
        data={items}
        keyExtractor={(it, idx) => String(it?.id ?? idx)}
        keyboardShouldPersistTaps="handled"
        ListHeaderComponent={
          <View>
            <View style={{ flexDirection: 'row', gap: spacing.sm, marginBottom: spacing.md }}>
              <Card style={{ flex: 1 }}>
                <Text style={s.statLabel}>Vehicles</Text>
                <Text style={s.statValue}>{num(stats.data?.vehicles?.total)}</Text>
              </Card>
              <Card style={{ flex: 1 }}>
                <Text style={s.statLabel}>Drivers</Text>
                <Text style={s.statValue}>{num(stats.data?.drivers?.total)}</Text>
              </Card>
              <Card style={{ flex: 1 }}>
                <Text style={s.statLabel}>Routes</Text>
                <Text style={s.statValue}>{num(stats.data?.routes?.total)}</Text>
              </Card>
            </View>
            <Card style={s.trips}>
              <ClipboardList color={colors.brand600} size={20} />
              <Text style={[s.name, { flex: 1 }]}>Trips: who drives what, and when</Text>
              <SmallButton title="Open" label="Open trips" onPress={() => router.push('/trips' as any)} />
            </Card>
            <View style={s.tabRow}>
              {(['vehicles', 'drivers', 'routes'] as Tab[]).map(t => (
                <Pressable
                  key={t}
                  testID={testId('tab', t)}
                  accessibilityRole="tab"
                  accessibilityState={{ selected: tab === t }}
                  onPress={() => setTab(t)}
                  style={[s.tab, tab === t && s.tabActive]}
                >
                  <Text style={[s.tabText, tab === t && s.tabTextActive]}>{t}</Text>
                </Pressable>
              ))}
            </View>
            <View style={{ gap: spacing.md, marginBottom: spacing.md }}>
              {expiring ? <ExpiringNotice text="Drivers whose licence expires within 30 days, the earliest first." onShowAll={() => router.setParams({ expiring: '' })} /> : null}
              <SearchField value={search} onChangeText={setSearch} placeholder={SEARCH_HINT[tab]} />
            </View>
          </View>
        }
        ItemSeparatorComponent={() => <View style={{ height: spacing.sm }} />}
        renderItem={({ item }) => (
          <Pressable disabled={!canManage} onPress={() => setForm({ item })} accessibilityRole={canManage ? 'button' : undefined} accessibilityHint={canManage ? `Edit this ${FLEET_NOUN[tab]}` : undefined}>
            {tab === 'vehicles' ? <VehicleCard item={item} /> : tab === 'drivers' ? <DriverCard item={item} /> : <RouteCard item={item} />}
          </Pressable>
        )}
        ListEmptyComponent={
          <ListState query={data} empty={{ icon: <Bus color={colors.gray300} size={40} />, title: query ? `No ${tab} match your search` : expiring ? 'No driver’s licence expires soon' : `No ${tab} yet`, subtitle: !query && !expiring && canManage ? `Tap + to add a ${FLEET_NOUN[tab]}.` : undefined }} />
        }
        ListFooterComponent={
          <PagedFooter loaded={items.length} total={data.total} hasMore={!!data.hasNextPage} loading={data.isFetchingNextPage} failed={data.isFetchNextPageError} onMore={() => void data.fetchNextPage()} />
        }
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} />}
      />

      {canManage ? (
        <Pressable testID="add" style={s.fab} onPress={() => setForm({})} accessibilityRole="button" accessibilityLabel={`Add ${FLEET_NOUN[tab]}`}>
          <Plus color={colors.white} size={24} />
        </Pressable>
      ) : null}

      {form ? <FleetForm kind={tab} item={form.item} onClose={() => setForm(null)} /> : null}
    </View>
  );
}

function VehicleCard({ item }: { item: any }) {
  return (
    <Card>
      <View style={{ flexDirection: 'row', gap: spacing.md }}>
        <View style={[s.iconBox, { backgroundColor: colors.purple50 }]}>
          <Bus color={colors.purple600} size={24} />
        </View>
        <View style={{ flex: 1 }}>
          <Text style={s.name}>{item.name || [item.brand ?? item.make, item.model].filter(Boolean).join(' ') || String(item.type ?? 'Vehicle').replace(/_/g, ' ')}</Text>
          <Text style={s.meta}>{item.plateNumber ?? item.licensePlate ?? '—'} · {countLabel(item.capacity, 'seat')}</Text>
        </View>
        <StatusBadge label={item.status ? String(item.status).replace(/_/g, ' ') : '—'} tone={item.status === 'AVAILABLE' ? 'green' : 'gray'} />
      </View>
    </Card>
  );
}
function DriverCard({ item }: { item: any }) {
  const license = licenseWarning(item.licenseExpiry);
  return (
    <Card>
      <View style={{ flexDirection: 'row', gap: spacing.md }}>
        <View style={[s.iconBox, { backgroundColor: colors.blue50 }]}>
          <UserCircle color={colors.blue600} size={24} />
        </View>
        <View style={{ flex: 1 }}>
          <Text style={s.name}>{item.firstName} {item.lastName}</Text>
          <Text style={s.meta}>{item.licenseNumber ?? '—'} · {item.phone ?? ''}</Text>
          {license ? <Text style={[s.meta, { color: colors.red600 }]}>{license}</Text> : null}
        </View>
        <StatusBadge label={item.status ? String(item.status).replace(/_/g, ' ') : '—'} tone={item.status === 'AVAILABLE' ? 'green' : 'gray'} />
      </View>
    </Card>
  );
}
function RouteCard({ item }: { item: any }) {
  return (
    <Card>
      <View style={{ flexDirection: 'row', gap: spacing.md }}>
        <View style={[s.iconBox, { backgroundColor: colors.green50 }]}>
          <MapPin color={colors.green600} size={24} />
        </View>
        <View style={{ flex: 1 }}>
          <Text style={s.name}>{item.name}</Text>
          <Text style={s.meta}>{[item.originCity, item.destCity].filter(Boolean).join(' to ') || '—'}{routeSeatsText(item) ? ` · ${routeSeatsText(item)}` : ''}</Text>
        </View>
        <StatusBadge label={item.status ? humanize(item.status) : '—'} tone={item.status === 'ACTIVE' ? 'green' : 'gray'} />
      </View>
    </Card>
  );
}

const s = StyleSheet.create({
  statLabel: { fontSize: fontSize.xs, color: colors.gray500 },
  statValue: { fontSize: fontSize.xl, fontWeight: '700', color: colors.gray900, marginTop: 2 },
  iconBox: { width: 44, height: 44, borderRadius: radius.lg, alignItems: 'center', justifyContent: 'center' },
  name: { fontSize: fontSize.sm, fontWeight: '700', color: colors.gray900 },
  meta: { fontSize: fontSize.xs, color: colors.gray500, marginTop: 2 },

  trips: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, marginBottom: spacing.md },
  tabRow: { flexDirection: 'row', backgroundColor: colors.white, borderRadius: radius.xl, padding: 4, borderWidth: 1, borderColor: colors.gray100, marginBottom: spacing.md },
  tab: { flex: 1, paddingVertical: 8, borderRadius: radius.lg, alignItems: 'center' },
  tabActive: { backgroundColor: colors.brand50 },
  tabText: { fontSize: fontSize.sm, color: colors.gray500, fontWeight: '600', textTransform: 'capitalize' },
  tabTextActive: { color: colors.brand600 },

  fab: {
    position: 'absolute', bottom: 24, right: 24,
    width: 56, height: 56, borderRadius: 28,
    backgroundColor: colors.brand500, alignItems: 'center', justifyContent: 'center',
    shadowColor: colors.brand500, shadowOpacity: 0.4, shadowRadius: 12, shadowOffset: { width: 0, height: 6 }, elevation: 8,
  },

});
