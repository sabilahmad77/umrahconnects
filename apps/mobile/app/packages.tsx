import { useState } from 'react';
import { FlatList, Pressable, RefreshControl, StyleSheet, View } from 'react-native';
import { Package } from 'lucide-react-native';
import { SmallButton } from '@/components/Actions';
import { EditNotice } from '@/components/EditNotice';
import { ChipPicker, Field, FormSheet } from '@/components/Forms';
import { ListState, RequireModule, useRefresh } from '@/components/States';
import { Text } from '@/components/Type';
import { Card, StatusBadge } from '@/components/UI';
import { useApiAction, useApiGet } from '@/hooks/use-api';
import { useEditForm } from '@/hooks/use-edit-form';
import { useAuthStore } from '@/lib/auth-store';
import { hasCapability } from '@/lib/pure/access';
import { humanize } from '@/lib/pure/documents';
import { countLabel } from '@/lib/pure/lists';
import { PACKAGE_TYPES, packageBody, packageDraft, packageSeatsLeft, seatsTakenText } from '@/lib/pure/operations';
import { formatMoney } from '@/lib/pure/payments';
import { colors, fontSize, page, spacing } from '@/lib/theme';

export default function PackagesRoute() {
  return <RequireModule module="packages"><PackagesScreen /></RequireModule>;
}

/** The trips an organization sells; a booking takes its price from one. */
function PackagesScreen() {
  const canManage = hasCapability(useAuthStore((st) => st.profile), 'booking:package:manage');
  const [form, setForm] = useState<{ item?: any } | null>(null);
  const packages = useApiGet<any>('/packages');
  const { refreshing, onRefresh } = useRefresh(packages);
  const items: any[] = Array.isArray(packages.data) ? packages.data : packages.data?.items ?? [];
  const total = packages.data?.total;
  return (
    <View style={{ flex: 1, backgroundColor: colors.gray50 }}>
      <FlatList
        keyboardShouldPersistTaps="handled"
        data={items}
        keyExtractor={(p) => p.id}
        contentContainerStyle={{ ...page, padding: spacing.lg, gap: spacing.sm, paddingBottom: spacing['3xl'] }}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} />}
        ListHeaderComponent={canManage ? <SmallButton title="New package" onPress={() => setForm({})} /> : null}
        renderItem={({ item: p }) => (
          <Pressable disabled={!canManage} onPress={() => setForm({ item: p })} accessibilityRole={canManage ? 'button' : undefined}>
            <Card>
              <View style={s.head}><Text style={s.title}>{p.name}</Text>{packageSeatsLeft(p) === 0 ? <StatusBadge label="Full" tone="red" /> : null}<StatusBadge label={humanize(p.tripType)} tone="brand" /></View>
              <Text style={s.price}>{formatMoney(p.basePriceCents, p.currency)} each</Text>
              <Text style={s.meta}>{[countLabel(p.durationDays, 'day'), seatsTakenText(p), countLabel(p._count?.bookings ?? 0, 'booking')].filter(Boolean).join(' · ')}</Text>
            </Card>
          </Pressable>
        )}
        ListEmptyComponent={<ListState query={packages} empty={{ icon: <Package color={colors.gray300} size={40} />, title: 'No packages yet', subtitle: canManage ? 'Bookings take their price from a package.' : undefined }} />}
        // The API returns the newest packages only, so say when there are more.
        ListFooterComponent={typeof total === 'number' && total > items.length ? <Text style={s.meta}>Showing the newest {items.length} of {total}.</Text> : null}
      />
      {form ? <PackageForm item={form.item} onClose={() => setForm(null)} /> : null}
    </View>
  );
}

function PackageForm({ item: opened, onClose }: { item?: any; onClose: () => void }) {
  const { d, setD, item, version, error, setError, fail, notice } = useEditForm(opened, packageDraft, opened && `/packages/${opened.id}`);
  const save = useApiAction('get');
  const field = (key: keyof typeof d) => ({ value: d[key], onChangeText: (value: string) => setD((x) => ({ ...x, [key]: value })) });
  const submit = () => {
    const result = packageBody(d, item);
    if ('problem' in result) return setError(result.problem);
    setError(null);
    save.mutate({ method: item ? 'put' : 'post', path: item ? `/packages/${item.id}` : '/packages', body: { ...result.body, rowVersion: version } }, { onSuccess: onClose, onError: (e) => fail(e) });
  };
  return (
    <FormSheet title={item ? 'Edit package' : 'New package'} cta="Save" busy={save.isPending} error={error}
      notice={<EditNotice notice={notice} noun="package" labels={{ price: 'Price per adult', days: 'Length in days', capacity: 'Most travelers' }} describe={{ type: humanize }} />} onClose={onClose} onSubmit={submit}>
      <Field label="Name" {...field('name')} placeholder="14-night Umrah" maxLength={255} />
      <ChipPicker label="Type" options={PACKAGE_TYPES} value={d.type} onChange={(type) => setD((x) => ({ ...x, type }))} format={humanize} />
      <Field label={`Price per adult in ${item?.currency ?? 'SAR'}`} {...field('price')} keyboardType="decimal-pad" />
      <Field label="Length in days (14 if empty)" {...field('days')} keyboardType="number-pad" />
      <Field label="Most travelers (40 if empty)" {...field('capacity')} keyboardType="number-pad" />
      {item && Number(item.bookedCount) > 0 ? <Text style={s.meta}>{countLabel(Number(item.bookedCount), 'seat')} already taken by bookings.</Text> : null}
      {item ? <Text style={s.meta}>Bookings already made keep the price they were made with.</Text> : null}
    </FormSheet>
  );
}

const s = StyleSheet.create({
  head: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  title: { flex: 1, fontSize: fontSize.base, fontWeight: '700', color: colors.gray900 },
  price: { fontSize: fontSize.sm, fontWeight: '700', color: colors.brand600, marginTop: 4 },
  meta: { fontSize: fontSize.xs, color: colors.gray500, marginTop: 4, lineHeight: 17 },
});
