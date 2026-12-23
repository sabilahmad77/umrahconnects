import { StyleSheet, View } from 'react-native';
import { confirmAction, SmallButton } from '@/components/Actions';
import { EditNotice } from '@/components/EditNotice';
import { ChipPicker, Field, FormSheet } from '@/components/Forms';
import { useApiAction } from '@/hooks/use-api';
import { useEditForm } from '@/hooks/use-edit-form';
import { dayField } from '@/lib/pure/dates';
import { humanize } from '@/lib/pure/documents';
import { centsField, driverBody, type FormResult, FLEET_STATUSES, routeBody, VEHICLE_TYPES, vehicleBody } from '@/lib/pure/operations';
import { spacing } from '@/lib/theme';

export type FleetKind = 'vehicles' | 'drivers' | 'routes';
export const FLEET_NOUN: Record<FleetKind, string> = { vehicles: 'vehicle', drivers: 'driver', routes: 'route' };

const START: Record<FleetKind, (item?: any) => Record<string, string>> = {
  vehicles: (v) => ({ brand: v?.brand ?? v?.make ?? '', model: v?.model ?? '', year: String(v?.year ?? ''), plate: v?.plateNumber ?? '', capacity: String(v?.capacity ?? ''), type: v?.type ?? 'VAN', status: v?.status ?? '', notes: v?.notes ?? '' }),
  drivers: (d) => ({ firstName: d?.firstName ?? '', lastName: d?.lastName ?? '', phone: d?.phone ?? '', email: d?.email ?? '', license: d?.licenseNumber ?? '', expiry: dayField(d?.licenseExpiry), status: d?.status ?? '', notes: d?.notes ?? '' }),
  routes: (r) => ({ name: r?.name ?? '', origin: r?.originCity ?? '', dest: r?.destCity ?? '', distance: String(r?.distanceKm ?? ''), minutes: String(r?.durationMins ?? ''), seats: String(r?.totalSeats ?? ''), seatPrice: centsField(r?.pricePerSeatCents), status: r?.status ?? '', notes: r?.notes ?? '' }),
};
/** Fields whose name in the code differs from the one on the form. */
const LABELS = { plate: 'Plate number', capacity: 'Seats', brand: 'Make', firstName: 'First name', lastName: 'Last name', license: 'License number', expiry: 'License expiry', name: 'Route name', origin: 'From city', dest: 'To city', minutes: 'Duration', seats: 'Seats for sale', seatPrice: 'Price per seat' };
const BODY: Record<FleetKind, (draft: any, item?: any) => FormResult> = { vehicles: vehicleBody, drivers: driverBody, routes: routeBody };

/** Adds or edits a vehicle, driver or route. Removing one archives it: its past trips stay. */
export function FleetForm({ kind, item: opened, onClose }: { kind: FleetKind; item?: any; onClose: () => void }) {
  const path = `/transport/${kind}${opened ? `/${opened.id}` : ''}`;
  const { d, setD, item, version, error, setError, fail, notice } = useEditForm(opened, START[kind], opened && path);
  const action = useApiAction('transport', 'picker');
  const noun = FLEET_NOUN[kind];
  const field = (key: string) => ({ value: d[key], onChangeText: (value: string) => setD((x) => ({ ...x, [key]: value })) });
  const done = { onSuccess: onClose, onError: (e: unknown) => fail(e) };
  const submit = () => {
    const result = BODY[kind](d, item);
    if ('problem' in result) return setError(result.problem);
    setError(null);
    action.mutate({ method: item ? 'put' : 'post', path, body: { ...result.body, rowVersion: version } }, done);
  };
  // A status that follows the trips is shown as it is, but only the others can be chosen.
  const settable: string[] = [...FLEET_STATUSES[kind]];
  const statuses = item && !settable.includes(item.status) ? [item.status, ...settable] : settable;

  return (
    <FormSheet title={item ? `Edit ${noun}` : `Add ${noun}`} cta="Save" busy={action.isPending} error={error} notice={<EditNotice notice={notice} noun={noun} labels={LABELS} />} onClose={onClose} onSubmit={submit}>
      {kind === 'vehicles' ? (
        <>
          <Field label="Plate number" {...field('plate')} autoCapitalize="characters" maxLength={30} />
          <Field label="Seats" {...field('capacity')} keyboardType="number-pad" />
          <ChipPicker label="Type" options={Object.keys(VEHICLE_TYPES)} value={d.type} onChange={(type) => setD((x) => ({ ...x, type }))} format={(t) => VEHICLE_TYPES[t]} />
          <Field label="Make" {...field('brand')} placeholder="Mercedes" maxLength={100} />
          <Field label="Model" {...field('model')} placeholder="Sprinter" maxLength={100} />
          <Field label="Year" {...field('year')} keyboardType="number-pad" />
        </>
      ) : kind === 'drivers' ? (
        <>
          <Field label="First name" {...field('firstName')} maxLength={100} />
          <Field label="Last name" {...field('lastName')} maxLength={100} />
          <Field label="Phone" {...field('phone')} keyboardType="phone-pad" maxLength={30} />
          <Field label="Email" {...field('email')} keyboardType="email-address" autoCapitalize="none" />
          <Field label="License number" {...field('license')} autoCapitalize="characters" maxLength={50} />
          <Field label="License expiry (YYYY-MM-DD)" {...field('expiry')} keyboardType="numbers-and-punctuation" />
        </>
      ) : (
        <>
          <Field label="Route name" {...field('name')} placeholder="Madinah to Makkah" maxLength={200} />
          <Field label="From city" {...field('origin')} maxLength={100} />
          <Field label="To city" {...field('dest')} maxLength={100} />
          <Field label="Distance (km)" {...field('distance')} keyboardType="number-pad" />
          <Field label="Duration (minutes)" {...field('minutes')} keyboardType="number-pad" />
          <Field label="Seats for sale (empty for no limit)" {...field('seats')} keyboardType="number-pad" />
          <Field label={`Price per seat in ${item?.currency ?? 'SAR'}`} {...field('seatPrice')} keyboardType="decimal-pad" />
        </>
      )}
      {item ? <ChipPicker label="Status" options={statuses} value={d.status} onChange={(status) => setD((x) => ({ ...x, status }))} format={humanize} /> : null}
      <Field label="Notes" {...field('notes')} multiline maxLength={5000} />
      {item && item.status !== 'INACTIVE' ? (
        <View style={s.remove}>
          <SmallButton title={`Remove ${noun}`} tone="danger" disabled={action.isPending} onPress={() => confirmAction(`Remove this ${noun}?`, 'It can no longer be chosen for new trips. Its past trips stay on record.', 'Remove', () => action.mutate({ method: 'delete', path }, done))} />
        </View>
      ) : null}
    </FormSheet>
  );
}

const s = StyleSheet.create({ remove: { alignItems: 'flex-start', marginTop: spacing.md } });
