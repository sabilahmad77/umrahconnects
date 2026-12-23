import { useState } from 'react';
import { FlatList, RefreshControl, StyleSheet, View } from 'react-native';
import { ClipboardList } from 'lucide-react-native';
import { alertFailure, confirmAction, DetailRow, SmallButton } from '@/components/Actions';
import { ChipPicker, Field, FormSheet } from '@/components/Forms';
import { FilterChips, PagedFooter, SearchField, useDebounced } from '@/components/ListControls';
import { DriverPicker, driverName, RoutePicker, VehiclePicker } from '@/components/ops/pickers';
import { ListState, RequireModule, useRefresh } from '@/components/States';
import { Text } from '@/components/Type';
import { Card, StatusBadge } from '@/components/UI';
import { useApiAction, usePagedList } from '@/hooks/use-api';
import { describeApiError } from '@/lib/api';
import { useAuthStore } from '@/lib/auth-store';
import { hasCapability } from '@/lib/pure/access';
import { momentFields, showMoment } from '@/lib/pure/dates';
import { humanize } from '@/lib/pure/documents';
import { searchParam } from '@/lib/pure/lists';
import { centsField, TRIP_ACTION, TRIP_START_STATUSES, TRIP_STATUSES, tripBody, type TripDraft, tripOpen } from '@/lib/pure/operations';
import { formatMoney } from '@/lib/pure/payments';
import { colors, fontSize, page, spacing } from '@/lib/theme';

const TONE: Record<string, any> = { DRAFT: 'gray', SCHEDULED: 'blue', CONFIRMED: 'brand', IN_PROGRESS: 'yellow', COMPLETED: 'green', CANCELLED: 'red' };

export default function TripsRoute() {
  return <RequireModule module="transport"><TripsScreen /></RequireModule>;
}

/** Which vehicle and driver run which trip, and moving each trip through the day. */
function TripsScreen() {
  const canManage = hasCapability(useAuthStore((st) => st.profile), 'transport:assignment:manage');
  const [status, setStatus] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [editing, setEditing] = useState<any | 'new' | null>(null);
  const query = searchParam(useDebounced(search));
  const list = usePagedList(['transport', 'trips'], '/transport/assignments', { search: query, status: status ?? undefined });
  const { refreshing, onRefresh } = useRefresh(list);

  return (
    <View style={{ flex: 1, backgroundColor: colors.gray50 }}>
      <FlatList
        data={list.items}
        keyExtractor={(t) => t.id}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={s.list}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} />}
        ListHeaderComponent={
          <View style={{ gap: spacing.sm }}>
            {canManage ? <SmallButton title="New trip" onPress={() => setEditing('new')} /> : null}
            <SearchField value={search} onChangeText={setSearch} placeholder="Customer or phone…" />
            <FilterChips options={TRIP_STATUSES} value={status} onChange={setStatus} />
          </View>
        }
        renderItem={({ item }) => <TripCard trip={item} canManage={canManage} onEdit={() => setEditing(item)} />}
        ListEmptyComponent={<ListState query={list} empty={{ icon: <ClipboardList color={colors.gray300} size={40} />, title: query || status ? 'No trips match this view' : 'No trips yet', subtitle: canManage && !query && !status ? 'A trip pairs a vehicle and driver with a pickup.' : undefined }} />}
        ListFooterComponent={<PagedFooter loaded={list.items.length} total={list.total} hasMore={!!list.hasNextPage} loading={list.isFetchingNextPage} failed={list.isFetchNextPageError} onMore={() => void list.fetchNextPage()} />}
      />
      {editing ? <TripForm trip={editing === 'new' ? undefined : editing} onClose={() => setEditing(null)} /> : null}
    </View>
  );
}

function TripCard({ trip, canManage, onEdit }: { trip: any; canManage: boolean; onEdit: () => void }) {
  const move = useApiAction('transport', 'picker');
  const go = (to: string) => move.mutate(
    to === 'CANCELLED' ? { path: `/transport/assignments/${trip.id}/cancel` } : { method: 'put', path: `/transport/assignments/${trip.id}`, body: { status: to } },
    { onError: alertFailure('The trip was not updated') },
  );
  const moves: string[] = Array.isArray(trip.allowedTransitions) ? trip.allowedTransitions : [];
  return (
    <Card>
      <View style={s.head}>
        <Text style={s.title}>{showMoment(trip.scheduledAt)}</Text>
        <StatusBadge label={humanize(trip.status)} tone={TONE[trip.status] ?? 'gray'} />
      </View>
      {trip.customerName ? <DetailRow label="Customer" value={[trip.customerName, trip.customerPhone].filter(Boolean).join(' · ')} /> : null}
      <DetailRow label="Route" value={trip.route?.name ?? 'Private transfer'} />
      {trip.pickupLocation || trip.dropoffLocation ? <DetailRow label="From and to" value={[trip.pickupLocation, trip.dropoffLocation].filter(Boolean).join(' to ')} /> : null}
      <DetailRow label="Vehicle" value={trip.vehicle?.plateNumber} />
      <DetailRow label="Driver" value={trip.driver ? driverName(trip.driver) : 'No driver yet'} />
      <DetailRow label="Passengers" value={trip.passengerCount} />
      {Number(trip.priceCents) > 0 ? <DetailRow label="Price" value={formatMoney(trip.priceCents, trip.currency)} /> : null}
      {trip.notes ? <Text style={s.notes}>{trip.notes}</Text> : null}
      {canManage && tripOpen(trip.status) ? (
        <View style={s.actions}>
          {moves.map((to) => (
            <SmallButton key={to} title={TRIP_ACTION[to] ?? humanize(to)} tone={to === 'CANCELLED' ? 'danger' : 'primary'} busy={move.isPending} onPress={() => to === 'CANCELLED'
              ? confirmAction('Cancel this trip?', 'The trip is closed and its seats go back to the vehicle and route. This cannot be undone.', 'Cancel trip', () => go(to))
              : go(to)} />
          ))}
          <SmallButton title="Edit" tone="quiet" onPress={onEdit} />
        </View>
      ) : null}
    </Card>
  );
}

function TripForm({ trip, onClose }: { trip?: any; onClose: () => void }) {
  const underWay = trip?.status === 'IN_PROGRESS';
  const start = momentFields(trip?.scheduledAt);
  const [d, setD] = useState<TripDraft>({
    vehicle: trip?.vehicle ?? null, driver: trip?.driver ?? null, route: trip?.route ?? null, day: start.day, time: start.time,
    passengers: String(trip?.passengerCount ?? 1), customerName: trip?.customerName ?? '', customerPhone: trip?.customerPhone ?? '', customerEmail: trip?.customerEmail ?? '',
    pickup: trip?.pickupLocation ?? '', dropoff: trip?.dropoffLocation ?? '', price: centsField(trip?.priceCents), status: 'SCHEDULED', notes: trip?.notes ?? '',
  });
  const [error, setError] = useState<string | null>(null);
  const save = useApiAction('transport', 'picker');
  const set = <K extends keyof TripDraft>(key: K) => (value: TripDraft[K]) => setD((x) => ({ ...x, [key]: value }));
  const submit = () => {
    const result = tripBody(d, trip);
    if ('problem' in result) return setError(result.problem);
    setError(null);
    save.mutate(trip ? { method: 'put', path: `/transport/assignments/${trip.id}`, body: result.body } : { path: '/transport/assignments', body: result.body },
      { onSuccess: onClose, onError: (e) => setError(describeApiError(e).message) });
  };
  return (
    <FormSheet title={trip ? 'Edit trip' : 'New trip'} cta="Save" busy={save.isPending} error={error} onClose={onClose} onSubmit={submit}>
      {underWay ? <Text style={s.hint}>This trip is under way. Its vehicle, driver, route, time and passengers are fixed until it completes.</Text> : (
        <>
          <VehiclePicker value={d.vehicle} onChange={set('vehicle')} />
          <DriverPicker value={d.driver} onChange={set('driver')} />
          <RoutePicker value={d.route} onChange={set('route')} />
          <Field label="Pickup day (YYYY-MM-DD)" value={d.day} onChangeText={set('day')} keyboardType="numbers-and-punctuation" placeholder="2027-01-15" />
          <Field label="Pickup time (24-hour)" value={d.time} onChangeText={set('time')} keyboardType="numbers-and-punctuation" placeholder="14:30" />
          <Field label="Passengers" value={d.passengers} onChangeText={set('passengers')} keyboardType="number-pad" />
        </>
      )}
      <Field label="Customer name" value={d.customerName} onChangeText={set('customerName')} maxLength={200} />
      <Field label="Customer phone" value={d.customerPhone} onChangeText={set('customerPhone')} keyboardType="phone-pad" maxLength={40} />
      <Field label="Customer email" value={d.customerEmail} onChangeText={set('customerEmail')} keyboardType="email-address" autoCapitalize="none" />
      <Field label="Pickup place" value={d.pickup} onChangeText={set('pickup')} maxLength={255} />
      <Field label="Drop-off place" value={d.dropoff} onChangeText={set('dropoff')} maxLength={255} />
      <Field label={`Price in ${trip?.currency ?? 'SAR'}`} value={d.price} onChangeText={set('price')} keyboardType="decimal-pad" />
      {trip ? null : <ChipPicker label="Record as" options={TRIP_START_STATUSES} value={d.status} onChange={set('status')} format={humanize} />}
      <Field label="Notes" value={d.notes} onChangeText={set('notes')} multiline maxLength={5000} />
      <Text style={s.hint}>Trips do not track payments. Bill the customer with an invoice in Finance.</Text>
    </FormSheet>
  );
}

const s = StyleSheet.create({
  list: { ...page, padding: spacing.lg, gap: spacing.sm, paddingBottom: spacing['3xl'] },
  head: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: spacing.sm, marginBottom: spacing.xs },
  title: { flex: 1, fontSize: fontSize.base, fontWeight: '700', color: colors.gray900 },
  notes: { fontSize: fontSize.sm, color: colors.gray600, marginTop: spacing.sm },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm, marginTop: spacing.md },
  hint: { fontSize: fontSize.xs, color: colors.gray500, lineHeight: 17 },
});
