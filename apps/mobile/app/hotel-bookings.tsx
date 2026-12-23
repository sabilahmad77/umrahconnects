import { useState } from 'react';
import { useLocalSearchParams } from 'expo-router';
import { FlatList, RefreshControl, StyleSheet, View } from 'react-native';
import { CalendarCheck2 } from 'lucide-react-native';
import { alertFailure, confirmAction, DetailRow, SmallButton } from '@/components/Actions';
import { EditNotice } from '@/components/EditNotice';
import { ChipPicker, Field, FormSheet } from '@/components/Forms';
import { FilterChips, SearchField } from '@/components/ListControls';
import { HotelPicker } from '@/components/ops/pickers';
import { RecordPicker } from '@/components/RecordPicker';
import { ErrorState, ListState, RequireModule, useRefresh } from '@/components/States';
import { Text } from '@/components/Type';
import { Card, StatusBadge } from '@/components/UI';
import { useApiAction, useApiGet } from '@/hooks/use-api';
import { useEditForm } from '@/hooks/use-edit-form';
import { useAuthStore } from '@/lib/auth-store';
import { hasCapability } from '@/lib/pure/access';
import { dayField, dayRange, typedDay } from '@/lib/pure/dates';
import { humanize } from '@/lib/pure/documents';
import { countLabel } from '@/lib/pure/lists';
import { centsField, STAY_ACTION, STAY_STATUSES, stayBody, type StayDraft } from '@/lib/pure/operations';
import { formatMoney } from '@/lib/pure/payments';
import { colors, fontSize, page, spacing } from '@/lib/theme';

const TONE: Record<string, any> = { PENDING: 'yellow', CONFIRMED: 'blue', CHECKED_IN: 'green', CHECKED_OUT: 'purple', COMPLETED: 'gray', CANCELLED: 'red' };

export default function HotelBookingsRoute() {
  return <RequireModule module="hotels"><HotelBookingsScreen /></RequireModule>;
}

/** Reservations at the organization's own hotels, from request to check-out. */
function HotelBookingsScreen() {
  const { hotelId } = useLocalSearchParams<{ hotelId?: string }>();
  const canManage = hasCapability(useAuthStore((st) => st.profile), 'hotel:allotment:manage');
  const [status, setStatus] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [form, setForm] = useState<{ stay?: any; needsRoom?: boolean } | null>(null);
  // The API returns every booking in the view at once; it has no search of its own.
  const list = useApiGet<any[]>('/hotels/bookings', { hotelId: hotelId || undefined, status: status ?? undefined });
  const { refreshing, onRefresh } = useRefresh(list);
  const q = search.trim().toLowerCase();
  const items = (Array.isArray(list.data) ? list.data : []).filter((b) => !q || [b.guestName, b.guestPhone, b.guestEmail, b.hotel?.name].some((v) => String(v ?? '').toLowerCase().includes(q)));

  return (
    <View style={{ flex: 1, backgroundColor: colors.gray50 }}>
      <FlatList
        data={items}
        keyExtractor={(b) => b.id}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={s.list}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} />}
        ListHeaderComponent={
          <View style={{ gap: spacing.sm }}>
            {canManage ? <SmallButton title="New booking" onPress={() => setForm({})} /> : null}
            <SearchField value={search} onChangeText={setSearch} placeholder="Guest, phone, email or hotel…" />
            <FilterChips options={STAY_STATUSES} value={status} onChange={setStatus} />
          </View>
        }
        renderItem={({ item }) => <StayCard stay={item} canManage={canManage} onEdit={(needsRoom) => setForm({ stay: item, needsRoom })} />}
        ListEmptyComponent={<ListState query={list} empty={{ icon: <CalendarCheck2 color={colors.gray300} size={40} />, title: q || status ? 'No bookings match this view' : 'No hotel bookings yet' }} />}
      />
      {form ? <StayForm {...form} hotelId={hotelId} onClose={() => setForm(null)} /> : null}
    </View>
  );
}

function StayCard({ stay, canManage, onEdit }: { stay: any; canManage: boolean; onEdit: (needsRoom?: boolean) => void }) {
  const move = useApiAction('get', 'hotels');
  const go = (to: string) => move.mutate({ method: 'put', path: `/hotels/bookings/${stay.id}`, body: { status: to } }, { onError: alertFailure('The booking was not updated') });
  const moves: string[] = Array.isArray(stay.allowedTransitions) ? stay.allowedTransitions : [];
  const act = (to: string) => {
    if (to === 'CHECKED_IN' && !stay.roomId) return onEdit(true);
    if (to === 'CANCELLED') return confirmAction(`Cancel the booking for ${stay.guestName}?`, 'The booking is closed and its room is freed for these dates. This cannot be undone.', 'Cancel booking', () => go(to));
    go(to);
  };
  return (
    <Card>
      <View style={s.head}>
        <Text style={s.title}>{stay.guestName}</Text>
        <StatusBadge label={humanize(stay.status)} tone={TONE[stay.status] ?? 'gray'} />
      </View>
      <DetailRow label="Hotel" value={stay.hotel?.name} />
      <DetailRow label="Room" value={stay.room ? stay.room.roomNumber : 'Not assigned'} />
      <DetailRow label="Stay" value={dayRange(stay.checkIn, stay.checkOut)} />
      <DetailRow label="Guests" value={stay.guests} />
      {stay.guestPhone || stay.guestEmail ? <DetailRow label="Contact" value={stay.guestPhone || stay.guestEmail} /> : null}
      <DetailRow label="Amount" value={formatMoney(stay.totalAmountCents, stay.currency)} />
      {stay.notes ? <Text style={s.notes}>{stay.notes}</Text> : null}
      {canManage && !['COMPLETED', 'CANCELLED'].includes(stay.status) ? (
        <View style={s.actions}>
          {moves.map((to) => <SmallButton key={to} title={to === 'CHECKED_IN' && !stay.roomId ? 'Assign room to check in' : STAY_ACTION[to] ?? humanize(to)} tone={to === 'CANCELLED' ? 'danger' : 'primary'} busy={move.isPending} onPress={() => act(to)} />)}
          <SmallButton title="Edit" tone="quiet" onPress={() => onEdit()} />
        </View>
      ) : null}
    </Card>
  );
}

const stayDraft = (stay?: any): StayDraft => ({
  hotel: null, guestName: stay?.guestName ?? '', guestEmail: stay?.guestEmail ?? '', guestPhone: stay?.guestPhone ?? '', guestNationality: stay?.guestNationality ?? '',
  checkIn: dayField(stay?.checkIn), checkOut: dayField(stay?.checkOut), guests: String(stay?.guests ?? 1), room: stay?.room ?? null,
  amount: centsField(stay?.totalAmountCents), status: 'PENDING', notes: stay?.notes ?? '',
});
const STAY_LABELS = { guestName: 'Guest name', guestEmail: 'Email', guestPhone: 'Phone', guestNationality: 'Nationality', checkIn: 'Check-in', checkOut: 'Check-out' };

function StayForm({ stay: opened, needsRoom, hotelId, onClose }: { stay?: any; needsRoom?: boolean; hotelId?: string; onClose: () => void }) {
  const given = useApiGet<any>(`/hotels/${hotelId}`, undefined, !opened && !!hotelId);
  const { d, setD, item: stay, version, error, setError, fail, notice } = useEditForm(opened, stayDraft, opened && `/hotels/bookings/${opened.id}`);
  const problem = error ?? (needsRoom && !d.room && !notice.conflict ? 'Assign a room before checking the guest in.' : null);
  const save = useApiAction('get', 'hotels');
  const set = <K extends keyof StayDraft>(key: K) => (value: StayDraft[K]) => setD((x) => ({ ...x, [key]: value }));
  // Opened from one hotel's page: that hotel is the starting choice.
  const hotel = d.hotel ?? (stay ? { id: stay.hotelId } : given.data ?? null);
  // A room is only known to be free for the days chosen.
  const setDay = (key: 'checkIn' | 'checkOut') => (value: string) => setD((x) => ({ ...x, [key]: value, room: stay && value === dayField(stay[key]) ? x.room : stay?.room ?? null }));
  const from = typedDay(d.checkIn);
  const to = typedDay(d.checkOut);
  const datesReady = !!hotel?.id && !!from && !!to && to > from;
  const free = useApiGet<any[]>(`/hotels/${hotel?.id}/room-availability`, { checkIn: from, checkOut: to, excludeBookingId: stay?.id }, datesReady);
  const rooms = Array.isArray(free.data) ? free.data : [];

  const submit = () => {
    // The sleeping capacity comes from the availability list when the booking itself does not carry it.
    const room = d.room ? rooms.find((r) => r.id === d.room.id) ?? d.room : null;
    const result = stayBody({ ...d, hotel, room }, stay, needsRoom);
    if ('problem' in result) return setError(result.problem);
    setError(null);
    save.mutate(stay ? { method: 'put', path: `/hotels/bookings/${stay.id}`, body: { ...result.body, rowVersion: version } } : { path: '/hotels/bookings', body: result.body },
      { onSuccess: onClose, onError: (e) => fail(e) });
  };
  return (
    <FormSheet title={stay ? 'Edit hotel booking' : 'New hotel booking'} cta="Save" busy={save.isPending} error={problem}
      notice={<EditNotice notice={notice} noun="booking" labels={STAY_LABELS} />} onClose={onClose} onSubmit={submit}>
      {stay ? <Text style={s.hint}>{stay.hotel?.name ?? 'Hotel'}, {humanize(stay.status).toLowerCase()}</Text> : <HotelPicker value={hotel} onChange={(h) => setD((x) => ({ ...x, hotel: h, room: null }))} />}
      <Field label="Guest name" value={d.guestName} onChangeText={set('guestName')} maxLength={200} />
      <Field label="Phone" value={d.guestPhone} onChangeText={set('guestPhone')} keyboardType="phone-pad" maxLength={40} />
      <Field label="Email" value={d.guestEmail} onChangeText={set('guestEmail')} keyboardType="email-address" autoCapitalize="none" />
      <Field label="Nationality (2-letter code)" value={d.guestNationality} onChangeText={set('guestNationality')} autoCapitalize="characters" maxLength={2} />
      <Field label="Check-in (YYYY-MM-DD)" value={d.checkIn} onChangeText={setDay('checkIn')} keyboardType="numbers-and-punctuation" placeholder="2027-01-15" />
      <Field label="Check-out (YYYY-MM-DD)" value={d.checkOut} onChangeText={setDay('checkOut')} keyboardType="numbers-and-punctuation" placeholder="2027-01-20" />
      <Field label="Guests" value={d.guests} onChangeText={set('guests')} keyboardType="number-pad" />
      {free.isError ? <ErrorState error={free.error} onRetry={() => void free.refetch()} compact /> : (
        <RecordPicker label="Room" value={d.room} onChange={set('room')} items={rooms} usable={(r) => r.available} noneLabel="Assign later" disabled={!free.data} empty="No room is free for these days"
          describe={(r) => ({ title: `Room ${r.roomNumber}`, detail: [r.capacity ? `sleeps ${r.capacity}` : null, r.roomType?.name, r.status === 'MAINTENANCE' ? 'under maintenance' : null].filter(Boolean).join(' · ') })} />
      )}
      <Text style={s.hint}>{!datesReady ? 'Choose the hotel and both days to see the free rooms.' : free.isLoading ? 'Checking which rooms are free…' : free.data ? `${countLabel(rooms.filter((r) => r.available).length, 'room')} free for these days` : ''}</Text>
      <Field label={`Amount in ${stay?.currency ?? 'SAR'}`} value={d.amount} onChangeText={set('amount')} keyboardType="decimal-pad" />
      {stay ? null : <ChipPicker label="Record as" options={['PENDING', 'CONFIRMED']} value={d.status} onChange={set('status')} format={(v) => (v === 'PENDING' ? 'Pending request' : 'Confirmed reservation')} />}
      <Field label="Notes" value={d.notes} onChangeText={set('notes')} multiline maxLength={5000} />
      <Text style={s.hint}>Bookings do not track payments. Bill the guest with an invoice in Finance.</Text>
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
