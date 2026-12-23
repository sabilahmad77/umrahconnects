import { useRef, useState } from 'react';
import { useRouter } from 'expo-router';
import { FlatList, Pressable, RefreshControl, StyleSheet, View } from 'react-native';
import { Inbox, Plus } from 'lucide-react-native';
import { Card, StatusBadge } from '@/components/UI';
import { ListState, RequireModule, useRefresh } from '@/components/States';
import { ChipPicker, Field, FormSheet } from '@/components/Forms';
import { FilterChips, PagedFooter } from '@/components/ListControls';
import { useCreateRequest, usePagedList } from '@/hooks/use-api';
import { describeApiError } from '@/lib/api';
import { useAuthStore } from '@/lib/auth-store';
import { hasCapability } from '@/lib/pure/access';
import { humanize, isIsoDate } from '@/lib/pure/documents';
import { formatMoney, toCents } from '@/lib/pure/payments';
import { countLabel } from '@/lib/pure/lists';
import { testId } from '@/lib/pure/test-id';
import { colors, fontSize, page, radius, spacing } from '@/lib/theme';
import { Text } from '@/components/Type';

export const SERVICE_TYPES = ['HOTEL', 'TRANSPORT', 'VISA', 'PACKAGE', 'GUIDE', 'CATERING', 'OTHER'] as const;
export const REQUEST_STATUS_TONE: Record<string, any> = { OPEN: 'blue', IN_NEGOTIATION: 'yellow', FULFILLED: 'green', CLOSED: 'gray', EXPIRED: 'gray' };
export const OFFER_STATUS_TONE: Record<string, any> = { PENDING: 'yellow', ACCEPTED: 'green', REJECTED: 'red', WITHDRAWN: 'gray' };

type Tab = 'mine' | 'open' | 'offers';
const TAB_LABEL: Record<Tab, string> = { mine: 'My requests', open: 'Open requests', offers: 'My offers' };

export default function RequestsRoute() {
  return <RequireModule module="requests"><Requests /></RequireModule>;
}

/** Service requests on the marketplace: a requester's own, and for providers, the open ones and their offers. */
function Requests() {
  const router = useRouter();
  const isProvider = hasCapability(useAuthStore((st) => st.profile), 'marketplace:listing:manage');
  const tabs: Tab[] = isProvider ? ['mine', 'open', 'offers'] : ['mine'];
  const [tab, setTab] = useState<Tab>('mine');
  const [serviceType, setServiceType] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);

  const mine = usePagedList(['marketplace', 'mine'], '/marketplace/requests/mine', {}, { enabled: tab === 'mine' });
  const open = usePagedList(['marketplace', 'open'], '/marketplace/requests/open', { serviceType: serviceType ?? undefined }, { enabled: tab === 'open' });
  const offers = usePagedList(['marketplace', 'my-offers'], '/marketplace/requests/offers/mine', {}, { enabled: tab === 'offers' });
  const active = tab === 'mine' ? mine : tab === 'open' ? open : offers;
  const { refreshing, onRefresh } = useRefresh(active);

  const goTo = (requestId?: string) => {
    if (requestId) router.push({ pathname: '/request/[id]', params: { id: requestId } } as any);
  };

  return (
    <View style={{ flex: 1, backgroundColor: colors.gray50 }}>
      <FlatList
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{ ...page, padding: spacing.lg, gap: spacing.sm, paddingBottom: 120 }}
        data={active.items}
        keyExtractor={(it) => it.id}
        ListHeaderComponent={
          <View style={{ gap: spacing.md, marginBottom: spacing.xs }}>
            {tabs.length > 1 ? (
              <View style={s.segment}>
                {tabs.map((k) => (
                  <Pressable key={k} testID={testId('tab', k)} onPress={() => setTab(k)} style={[s.segBtn, tab === k && s.segBtnActive]} accessibilityRole="tab" accessibilityState={{ selected: tab === k }}>
                    <Text style={[s.segText, tab === k && s.segTextActive]}>{TAB_LABEL[k]}</Text>
                  </Pressable>
                ))}
              </View>
            ) : null}
            {tab === 'open' ? <FilterChips options={SERVICE_TYPES} value={serviceType} onChange={setServiceType} /> : null}
          </View>
        }
        renderItem={({ item }) => tab === 'offers' ? (
          <Pressable onPress={() => goTo(item.requestId)} accessibilityRole="button">
            <Card>
              <View style={s.head}>
                <View style={{ flex: 1 }}>
                  <Text style={s.name} numberOfLines={2}>{item.title}</Text>
                  <Text style={s.meta} numberOfLines={1}>On: {item.request?.title ?? 'request'}</Text>
                </View>
                <StatusBadge label={humanize(item.status)} tone={OFFER_STATUS_TONE[item.status] ?? 'gray'} />
              </View>
              <Text style={s.amount}>{formatMoney(item.priceCents, item.currency)}</Text>
            </Card>
          </Pressable>
        ) : (
          <Pressable onPress={() => goTo(item.id)} accessibilityRole="button">
            <Card>
              <View style={s.head}>
                <View style={{ flex: 1 }}>
                  <Text style={s.name} numberOfLines={2}>{item.title}</Text>
                  <Text style={s.meta} numberOfLines={1}>
                    {humanize(item.serviceType)}{item.city ? ` · ${item.city}` : ''}{item.travelers ? ` · ${countLabel(item.travelers, 'traveler')}` : ''}
                  </Text>
                  {tab === 'mine' ? <Text style={s.meta}>{countLabel((item.offers ?? []).length, 'offer')}</Text> : null}
                </View>
                <StatusBadge label={humanize(item.status)} tone={REQUEST_STATUS_TONE[item.status] ?? 'gray'} />
              </View>
            </Card>
          </Pressable>
        )}
        ListEmptyComponent={
          <ListState query={active} skeletons={4} empty={{
            icon: <Inbox color={colors.gray300} size={40} />,
            title: tab === 'mine' ? 'No requests yet' : tab === 'open' ? 'No open requests' : 'You have not sent any offers',
            subtitle: tab === 'mine' ? 'Tap + to ask providers for a quote.' : undefined,
          }} />
        }
        ListFooterComponent={
          <PagedFooter loaded={active.items.length} total={active.total} hasMore={!!active.hasNextPage} loading={active.isFetchingNextPage} failed={active.isFetchNextPageError} onMore={() => void active.fetchNextPage()} />
        }
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} />}
      />

      {tab === 'mine' ? (
        <Pressable testID="add" style={s.fab} onPress={() => setCreating(true)} accessibilityRole="button" accessibilityLabel="New request">
          <Plus color={colors.white} size={24} />
        </Pressable>
      ) : null}
      {creating ? <CreateRequestSheet onClose={() => setCreating(false)} /> : null}
    </View>
  );
}

function CreateRequestSheet({ onClose }: { onClose: () => void }) {
  const create = useCreateRequest();
  const [serviceType, setServiceType] = useState<string>('HOTEL');
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [city, setCity] = useState('');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [travelers, setTravelers] = useState('1');
  const [budgetMax, setBudgetMax] = useState('');
  const [error, setError] = useState<string | null>(null);
  // The same details retried keep one key, so a lost response cannot post the request twice.
  const attempt = useRef<{ body: string; key: string } | null>(null);

  const submit = async () => {
    if (create.isPending) return;
    setError(null);
    if (!title.trim()) return setError('Give your request a title.');
    if (dateFrom && !isIsoDate(dateFrom)) return setError('Use the format YYYY-MM-DD for the start date.');
    if (dateTo && !isIsoDate(dateTo)) return setError('Use the format YYYY-MM-DD for the end date.');
    if (dateFrom && dateTo && dateTo < dateFrom) return setError('The end date cannot be before the start date.');
    const count = Number(travelers);
    if (!Number.isInteger(count) || count < 1 || count > 500) return setError('Travelers must be a whole number from 1 to 500.');
    const budget = budgetMax.trim() ? toCents(budgetMax) : undefined;
    if (budget === null) return setError('Enter the budget as a number with at most two decimals.');
    const vars = {
      serviceType, title: title.trim(), description: description.trim() || undefined, city: city.trim() || undefined,
      dateFrom: dateFrom || undefined, dateTo: dateTo || undefined, travelers: count, budgetMaxCents: budget,
    };
    const body = JSON.stringify(vars);
    if (attempt.current?.body !== body) attempt.current = { body, key: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}` };
    try {
      await create.mutateAsync({ ...vars, idempotencyKey: attempt.current.key });
      onClose();
    } catch (e) {
      setError(describeApiError(e).message);
    }
  };

  return (
    <FormSheet title="New request" cta="Post" busy={create.isPending} error={error} onClose={onClose} onSubmit={() => void submit()}>
      <ChipPicker label="What do you need?" options={SERVICE_TYPES} value={serviceType} onChange={setServiceType} format={humanize} />
      <Field label="Title *" value={title} onChangeText={setTitle} maxLength={200} placeholder="Family room near the Haram" />
      <Field label="Details" value={description} onChangeText={setDescription} multiline maxLength={5000} />
      <Field label="City" value={city} onChangeText={setCity} maxLength={100} placeholder="Makkah" />
      <View style={{ flexDirection: 'row', gap: spacing.sm }}>
        <View style={{ flex: 1 }}><Field label="From (YYYY-MM-DD)" keyboardType="numbers-and-punctuation" value={dateFrom} onChangeText={setDateFrom} autoCapitalize="none" autoCorrect={false} /></View>
        <View style={{ flex: 1 }}><Field label="To (YYYY-MM-DD)" keyboardType="numbers-and-punctuation" value={dateTo} onChangeText={setDateTo} autoCapitalize="none" autoCorrect={false} /></View>
      </View>
      <View style={{ flexDirection: 'row', gap: spacing.sm }}>
        <View style={{ flex: 1 }}><Field label="Travelers" value={travelers} onChangeText={setTravelers} keyboardType="number-pad" /></View>
        <View style={{ flex: 1 }}><Field label="Budget up to (SAR)" value={budgetMax} onChangeText={setBudgetMax} keyboardType="decimal-pad" /></View>
      </View>
    </FormSheet>
  );
}

const s = StyleSheet.create({
  segment: { flexDirection: 'row', backgroundColor: colors.gray100, borderRadius: radius.lg, padding: 3 },
  segBtn: { flex: 1, paddingVertical: 8, borderRadius: radius.md, alignItems: 'center' },
  segBtnActive: { backgroundColor: colors.white },
  segText: { fontSize: fontSize.xs, color: colors.gray500, fontWeight: '600' },
  segTextActive: { color: colors.brand600 },
  head: { flexDirection: 'row', gap: spacing.md, alignItems: 'flex-start' },
  name: { fontSize: fontSize.base, fontWeight: '600', color: colors.gray800 },
  meta: { fontSize: fontSize.xs, color: colors.gray500, marginTop: 2 },
  amount: { fontSize: fontSize.base, fontWeight: '700', color: colors.brand600, marginTop: spacing.sm },
  fab: {
    position: 'absolute', bottom: 24, right: 24, width: 56, height: 56, borderRadius: 28,
    backgroundColor: colors.brand500, alignItems: 'center', justifyContent: 'center',
    shadowColor: colors.brand500, shadowOpacity: 0.4, shadowRadius: 12, shadowOffset: { width: 0, height: 6 }, elevation: 8,
  },
});
