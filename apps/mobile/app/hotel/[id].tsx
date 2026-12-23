import { useState } from 'react';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { Pressable, RefreshControl, ScrollView, StyleSheet, View } from 'react-native';
import { DetailRow, SectionHead, SmallButton } from '@/components/Actions';
import { HotelForm, RoomForm, RoomTypeForm } from '@/components/ops/HotelForms';
import { ErrorState, num, RequireModule, useRefresh } from '@/components/States';
import { Text } from '@/components/Type';
import { Card, Skeleton, StatusBadge } from '@/components/UI';
import { useApiGet } from '@/hooks/use-api';
import { useAuthStore } from '@/lib/auth-store';
import { hasCapability } from '@/lib/pure/access';
import { humanize } from '@/lib/pure/documents';
import { formatMoney } from '@/lib/pure/payments';
import { colors, fontSize, page, radius, spacing } from '@/lib/theme';

export default function HotelRoute() {
  return <RequireModule module="hotels"><HotelDetail /></RequireModule>;
}

/** One hotel with its rooms. Hotels shared by the platform are read-only; contracts stay on the website. */
function HotelDetail() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  const hotel = useApiGet<any>(`/hotels/${id}`, undefined, !!id);
  const { refreshing, onRefresh } = useRefresh(hotel);
  const [form, setForm] = useState<{ kind: 'hotel' | 'room' | 'type'; item?: any } | null>(null);
  const h = hotel.data;
  const canManage = hasCapability(useAuthStore((st) => st.profile), 'hotel:allotment:manage') && !!h && !h.isShared;
  const rooms: any[] = (Array.isArray(h?.rooms) ? h.rooms : []).filter((r: any) => r.status !== 'INACTIVE');
  const types: any[] = Array.isArray(h?.roomTypes) ? h.roomTypes : [];

  return (
    <>
      <ScrollView keyboardShouldPersistTaps="handled" style={{ backgroundColor: colors.gray50 }} contentContainerStyle={s.page} refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} />}>
        {hotel.isLoading ? <Skeleton h={180} style={{ borderRadius: radius.xl }} />
          : hotel.isError ? <ErrorState error={hotel.error} onRetry={() => void hotel.refetch()} />
          : h ? (
            <>
              <Card>
                <View style={s.head}>
                  <Text style={s.title}>{h.name}</Text>
                  <StatusBadge label={humanize(h.status)} tone={h.status === 'ACTIVE' ? 'green' : 'gray'} />
                </View>
                {h.isShared ? <Text style={s.meta}>Listed by Umrah Connect, so it cannot be changed here.</Text> : null}
                <DetailRow label="City" value={[h.area, h.city].filter(Boolean).join(', ')} />
                <DetailRow label="Star rating" value={h.starRating} />
                <DetailRow label="Distance to the Haram" value={h.distanceToHaram == null ? null : `${num(h.distanceToHaram)} m`} />
                <DetailRow label="Check-in and check-out" value={[h.checkInTime, h.checkOutTime].filter(Boolean).join(' / ')} />
                <DetailRow label="Contact" value={[h.contactPerson, h.phone].filter(Boolean).join(' · ')} />
                <View style={s.actions}>
                  <SmallButton title="Bookings" onPress={() => router.push({ pathname: '/hotel-bookings', params: { hotelId: h.id } } as any)} />
                  {canManage ? <SmallButton title="Edit" tone="quiet" onPress={() => setForm({ kind: 'hotel' })} /> : null}
                </View>
              </Card>

              <Card>
                <SectionHead title={`Room types (${types.length})`}>{canManage ? <SmallButton title="Add" label="Add room type" testID="add-room-type" tone="quiet" onPress={() => setForm({ kind: 'type' })} /> : null}</SectionHead>
                {types.length === 0 ? <Text style={s.meta}>No room types yet.</Text> : types.map((t) => (
                  <Pressable key={t.id} disabled={!canManage} onPress={() => setForm({ kind: 'type', item: t })} style={s.item} accessibilityRole={canManage ? 'button' : undefined}>
                    <View style={{ flex: 1 }}><Text style={s.value}>{t.name}</Text><Text style={s.meta}>Sleeps {t.occupancy ?? '—'}</Text></View>
                    <Text style={s.value}>{Number(t.basePriceCents) > 0 ? formatMoney(t.basePriceCents) : 'No price'}</Text>
                  </Pressable>
                ))}
              </Card>

              <Card>
                <SectionHead title={`Rooms (${rooms.length})`}>{canManage ? <SmallButton title="Add" label="Add room" testID="add-room" tone="quiet" onPress={() => setForm({ kind: 'room' })} /> : null}</SectionHead>
                {rooms.length === 0 ? <Text style={s.meta}>No rooms yet. Add rooms so guests can be checked in.</Text> : rooms.map((r) => (
                  <Pressable key={r.id} disabled={!canManage} onPress={() => setForm({ kind: 'room', item: r })} style={s.item} accessibilityRole={canManage ? 'button' : undefined}>
                    <View style={{ flex: 1 }}>
                      <Text style={s.value}>Room {r.roomNumber}</Text>
                      <Text style={s.meta}>{[types.find((t) => t.id === r.roomTypeId)?.name, `sleeps ${r.capacity}`, r.floor ? `floor ${r.floor}` : null, Number(r.pricePerNightCents) > 0 ? `${formatMoney(r.pricePerNightCents)} a night` : null].filter(Boolean).join(' · ')}</Text>
                    </View>
                    <StatusBadge label={humanize(r.status)} tone={r.status === 'AVAILABLE' ? 'green' : r.status === 'OCCUPIED' ? 'blue' : 'yellow'} />
                  </Pressable>
                ))}
              </Card>
            </>
          ) : null}
      </ScrollView>
      {form?.kind === 'hotel' ? <HotelForm hotel={h} onClose={() => setForm(null)} /> : null}
      {form?.kind === 'room' ? <RoomForm hotelId={id} room={form.item} roomTypes={types.filter((t) => t.status !== 'INACTIVE' || t.id === form.item?.roomTypeId)} onClose={() => setForm(null)} /> : null}
      {form?.kind === 'type' ? <RoomTypeForm hotelId={id} type={form.item} onClose={() => setForm(null)} /> : null}
    </>
  );
}

const s = StyleSheet.create({
  page: { ...page, padding: spacing.lg, gap: spacing.md, paddingBottom: spacing['3xl'] },
  head: { flexDirection: 'row', gap: spacing.md, alignItems: 'center', marginBottom: spacing.sm },
  title: { flex: 1, fontSize: fontSize.lg, fontWeight: '700', color: colors.gray900 },
  meta: { fontSize: fontSize.xs, color: colors.gray500, marginTop: 2 },
  value: { fontSize: fontSize.sm, color: colors.gray800, fontWeight: '600' },
  item: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, paddingVertical: 10, borderTopWidth: 1, borderTopColor: colors.gray100, marginTop: spacing.xs },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm, marginTop: spacing.md },
});
