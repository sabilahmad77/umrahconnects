import { StyleSheet, View } from 'react-native';
import { confirmAction, SmallButton } from '@/components/Actions';
import { EditNotice } from '@/components/EditNotice';
import { ChipPicker, Field, FormSheet } from '@/components/Forms';
import { useApiAction } from '@/hooks/use-api';
import { useEditForm } from '@/hooks/use-edit-form';
import { humanize } from '@/lib/pure/documents';
import { centsField, hotelBody, hotelDraft, ROOM_SETTABLE_STATUSES, roomBody, type RoomDraft, roomTypeBody } from '@/lib/pure/operations';
import { spacing } from '@/lib/theme';

/** Adds or edits one of the organization's hotels. Its room count follows the rooms added to it. */
export function HotelForm({ hotel: opened, onClose }: { hotel?: any; onClose: () => void }) {
  const { d, setD, item: hotel, version, error, setError, fail, notice } = useEditForm(opened, hotelDraft, opened && `/hotels/${opened.id}`);
  const save = useApiAction('hotels', 'get', 'picker');
  const field = (key: keyof typeof d) => ({ value: d[key], onChangeText: (value: string) => setD((x) => ({ ...x, [key]: value })) });
  const submit = () => {
    const result = hotelBody(d, hotel);
    if ('problem' in result) return setError(result.problem);
    setError(null);
    save.mutate({ method: hotel ? 'put' : 'post', path: hotel ? `/hotels/${hotel.id}` : '/hotels', body: { ...result.body, rowVersion: version } }, { onSuccess: onClose, onError: (e) => fail(e) });
  };
  return (
    <FormSheet title={hotel ? 'Edit hotel' : 'Add hotel'} cta="Save" busy={save.isPending} error={error}
      notice={<EditNotice notice={notice} noun="hotel" labels={{ name: 'Hotel name', stars: 'Star rating', distance: 'Distance to the Haram', contact: 'Contact person', checkIn: 'Check-in time', checkOut: 'Check-out time' }} />} onClose={onClose} onSubmit={submit}>
      <Field label="Hotel name" {...field('name')} maxLength={255} />
      <Field label="City" {...field('city')} maxLength={100} />
      <Field label="Country (2-letter code)" {...field('country')} autoCapitalize="characters" maxLength={2} />
      <Field label="Star rating (1 to 5)" {...field('stars')} keyboardType="number-pad" maxLength={1} />
      <Field label="Area" {...field('area')} placeholder="Ajyad" maxLength={120} />
      <Field label="Address" {...field('address')} maxLength={1000} />
      <Field label="Distance to the Haram (meters)" {...field('distance')} keyboardType="number-pad" />
      <Field label="Check-in time" {...field('checkIn')} keyboardType="numbers-and-punctuation" placeholder="15:00" />
      <Field label="Check-out time" {...field('checkOut')} keyboardType="numbers-and-punctuation" placeholder="12:00" />
      <Field label="Contact person" {...field('contact')} maxLength={150} />
      <Field label="Phone" {...field('phone')} keyboardType="phone-pad" maxLength={40} />
      <Field label="Email" {...field('email')} keyboardType="email-address" autoCapitalize="none" />
      <Field label="Notes" {...field('notes')} multiline maxLength={5000} />
    </FormSheet>
  );
}

const roomDraft = (room?: any): RoomDraft => ({
  number: room?.roomNumber ?? '', floor: room?.floor ?? '', capacity: String(room?.capacity ?? 2), beds: String(room?.bedCount ?? ''),
  price: centsField(room?.pricePerNightCents), roomTypeId: room?.roomTypeId ?? '', status: room?.status ?? 'AVAILABLE',
});

export function RoomForm({ hotelId, room: opened, roomTypes, onClose }: { hotelId: string; room?: any; roomTypes: any[]; onClose: () => void }) {
  const { d, setD, item: room, version, error, setError, fail, notice } = useEditForm(opened, roomDraft, opened && `/hotels/${hotelId}/rooms`);
  const action = useApiAction('hotels', 'get');
  const set = (key: keyof RoomDraft) => (value: string) => setD((x) => ({ ...x, [key]: value }));
  const path = room ? `/hotels/rooms/${room.id}` : `/hotels/${hotelId}/rooms`;
  const done = { onSuccess: onClose, onError: (e: unknown) => fail(e) };
  const submit = () => {
    const result = roomBody(d, room);
    if ('problem' in result) return setError(result.problem);
    setError(null);
    action.mutate({ method: room ? 'put' : 'post', path, body: { ...result.body, rowVersion: version } }, done);
  };
  const statuses: string[] = room?.status === 'OCCUPIED' ? ['OCCUPIED', ...ROOM_SETTABLE_STATUSES] : [...ROOM_SETTABLE_STATUSES];
  const typeName = (id: string) => roomTypes.find((t) => t.id === id)?.name ?? 'None';
  return (
    <FormSheet title={room ? 'Edit room' : 'Add room'} cta="Save" busy={action.isPending} error={error}
      notice={<EditNotice notice={notice} noun="room" labels={{ number: 'Room number', capacity: 'Sleeps', price: 'Price per night', roomTypeId: 'Room type' }} describe={{ roomTypeId: typeName, status: humanize }} />} onClose={onClose} onSubmit={submit}>
      <Field label="Room number" value={d.number} onChangeText={set('number')} maxLength={40} />
      <Field label="Floor" value={d.floor} onChangeText={set('floor')} maxLength={20} />
      <Field label="Sleeps" value={d.capacity} onChangeText={set('capacity')} keyboardType="number-pad" />
      <Field label="Beds" value={d.beds} onChangeText={set('beds')} keyboardType="number-pad" />
      <Field label="Price per night in SAR" value={d.price} onChangeText={set('price')} keyboardType="decimal-pad" />
      {roomTypes.length ? <ChipPicker label="Room type" options={['', ...roomTypes.map((t) => t.id)]} value={d.roomTypeId} onChange={set('roomTypeId')} format={typeName} /> : null}
      {room ? <ChipPicker label="Status" options={statuses} value={d.status} onChange={set('status')} format={humanize} /> : null}
      {room && room.status !== 'INACTIVE' ? (
        <View style={s.remove}>
          <SmallButton title="Remove room" tone="danger" disabled={action.isPending} onPress={() => confirmAction(`Remove room ${room.roomNumber}?`, 'It can no longer be booked. Its past bookings stay on record.', 'Remove', () => action.mutate({ method: 'delete', path }, done))} />
        </View>
      ) : null}
    </FormSheet>
  );
}

const roomTypeDraft = (type?: any) => ({ name: type?.name ?? '', occupancy: String(type?.occupancy ?? 2), price: centsField(type?.basePriceCents) });

export function RoomTypeForm({ hotelId, type: opened, onClose }: { hotelId: string; type?: any; onClose: () => void }) {
  const { d, setD, item: type, version, error, setError, fail, notice } = useEditForm(opened, roomTypeDraft, opened && `/hotels/${hotelId}/room-types`);
  const save = useApiAction('hotels', 'get');
  const submit = () => {
    const result = roomTypeBody(d);
    if ('problem' in result) return setError(result.problem);
    setError(null);
    save.mutate({ method: type ? 'put' : 'post', path: type ? `/hotels/room-types/${type.id}` : `/hotels/${hotelId}/room-types`, body: { ...result.body, rowVersion: version } }, { onSuccess: onClose, onError: (e) => fail(e) });
  };
  return (
    <FormSheet title={type ? 'Edit room type' : 'Add room type'} cta="Save" busy={save.isPending} error={error}
      notice={<EditNotice notice={notice} noun="room type" labels={{ occupancy: 'Sleeps', price: 'Usual price per night' }} />} onClose={onClose} onSubmit={submit}>
      <Field label="Name" value={d.name} onChangeText={(name) => setD((x) => ({ ...x, name }))} placeholder="Double" maxLength={100} />
      <Field label="Sleeps" value={d.occupancy} onChangeText={(occupancy) => setD((x) => ({ ...x, occupancy }))} keyboardType="number-pad" />
      <Field label="Usual price per night in SAR" value={d.price} onChangeText={(price) => setD((x) => ({ ...x, price }))} keyboardType="decimal-pad" />
    </FormSheet>
  );
}

const s = StyleSheet.create({ remove: { alignItems: 'flex-start', marginTop: spacing.md } });
