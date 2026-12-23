import { useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { alertFailure, confirmAction, SmallButton } from '@/components/Actions';
import { EditNotice } from '@/components/EditNotice';
import { ChipPicker, Field, FormSheet, type ReasonPrompt, ReasonSheet } from '@/components/Forms';
import { GroupPicker, TravelerPicker } from '@/components/ops/pickers';
import { RecordPicker } from '@/components/RecordPicker';
import { ErrorState } from '@/components/States';
import { Text } from '@/components/Type';
import { useApiAction, useApiGet } from '@/hooks/use-api';
import { useEditForm } from '@/hooks/use-edit-form';
import { describeApiError } from '@/lib/api';
import { useAuthStore } from '@/lib/auth-store';
import { hasCapability } from '@/lib/pure/access';
import { dayField } from '@/lib/pure/dates';
import { humanize } from '@/lib/pure/documents';
import { bookingCancellable, bookingEditBody, bookingMoves, bookingTravelers, leftText, newBookingBody, type NewBookingDraft, newBookingTotal, packageSeatsLeft } from '@/lib/pure/operations';
import { formatMoney } from '@/lib/pure/payments';
import { colors, fontSize, spacing } from '@/lib/theme';

const packagesOf = (data: any): any[] => (Array.isArray(data) ? data : data?.items ?? []);
const describePackage = (p: any) => ({ title: p.name ?? 'Package', detail: [p.tripType ? humanize(p.tripType) : null, Number(p.basePriceCents) > 0 ? `${formatMoney(p.basePriceCents, p.currency)} each` : null, leftText(packageSeatsLeft(p), 'seat')].filter(Boolean).join(' · ') });

export function NewBookingForm({ onClose, onCreated }: { onClose: () => void; onCreated: (booking: any) => void }) {
  // A deposit marks money as received, so only accounts that record payments enter one.
  const canDeposit = hasCapability(useAuthStore((st) => st.profile), 'finance:payment:process');
  const packages = useApiGet<any>('/packages');
  const [d, setD] = useState<NewBookingDraft>({ pkg: null, lead: null, travelers: '1', total: '', deposit: '', departure: '', ret: '', status: 'DRAFT', notes: '' });
  const [error, setError] = useState<string | null>(null);
  const create = useApiAction('bookings', 'finance', 'reports', 'get');
  const set = <K extends keyof NewBookingDraft>(key: K) => (value: NewBookingDraft[K]) => setD((x) => ({ ...x, [key]: value }));
  const currency = d.pkg?.currency ?? 'SAR';
  const total = newBookingTotal(d);
  const submit = () => {
    // The list is read again after a refusal, so its count of free seats is newer than the chosen row's.
    const pkg = packagesOf(packages.data).find((p) => p.id === d.pkg?.id) ?? d.pkg;
    const result = newBookingBody({ ...d, pkg });
    if ('problem' in result) return setError(result.problem);
    setError(null);
    create.mutate({ path: '/bookings', body: result.body }, { onSuccess: (b) => { onClose(); onCreated(b); }, onError: (e) => setError(describeApiError(e).message) });
  };
  return (
    <FormSheet title="New booking" cta="Create" busy={create.isPending} error={error} onClose={onClose} onSubmit={submit}>
      {packages.isError ? <ErrorState error={packages.error} onRetry={() => void packages.refetch()} compact />
        : <RecordPicker label="Package" value={d.pkg} onChange={set('pkg')} items={packagesOf(packages.data)} disabled={packages.isLoading} placeholder={packages.isLoading ? 'Loading packages…' : 'Choose a package…'} empty="No packages yet. Add one under Packages first." describe={describePackage} />}
      <TravelerPicker label="Lead traveler" value={d.lead} onChange={set('lead')} />
      <Field label="Number of travelers" value={d.travelers} onChangeText={set('travelers')} keyboardType="number-pad" />
      <Field label={`Agreed total in ${currency} (empty for the package price)`} value={d.total} onChangeText={set('total')} keyboardType="decimal-pad" />
      {canDeposit ? <Field label={`Deposit already received in ${currency}`} value={d.deposit} onChangeText={set('deposit')} keyboardType="decimal-pad" /> : null}
      <Field label="Departure (YYYY-MM-DD)" value={d.departure} onChangeText={set('departure')} keyboardType="numbers-and-punctuation" />
      <Field label="Return (YYYY-MM-DD)" value={d.ret} onChangeText={set('ret')} keyboardType="numbers-and-punctuation" />
      <ChipPicker label="Status" options={['DRAFT', 'CONFIRMED']} value={d.status} onChange={set('status')} format={humanize} />
      <Field label="Notes" value={d.notes} onChangeText={set('notes')} multiline maxLength={5000} />
      <Text style={s.total}>Total: {total === null ? '—' : formatMoney(total, currency)}</Text>
    </FormSheet>
  );
}

/** The changes this account may make to one booking. Money moves only through its invoice. */
export function BookingActions({ booking: b, onInvoice, hasInvoice }: { booking: any; onInvoice: (id: string) => void; hasInvoice: boolean }) {
  const profile = useAuthStore((st) => st.profile);
  const canUpdate = hasCapability(profile, 'booking:booking:update');
  const canCancel = hasCapability(profile, 'booking:booking:cancel') && bookingCancellable(b.status);
  const canInvoice = canUpdate && hasCapability(profile, 'finance:invoice:create') && !hasInvoice && !['CANCELLED', 'REFUNDED'].includes(b.status);
  const act = useApiAction('bookings', 'finance', 'reports');
  const [editing, setEditing] = useState(false);
  const [prompt, setPrompt] = useState<ReasonPrompt | null>(null);
  if (!canUpdate && !canCancel) return null;
  const cancel = () => setPrompt({
    title: `Cancel ${b.bookingRef}`, cta: 'Cancel booking', minLength: 0,
    label: `A cancelled booking cannot be reopened.${Number(b.paidAmountCents) > 0 ? ` ${formatMoney(b.paidAmountCents, b.currency)} was paid; refund it from the invoice on the website.` : ''} Reason (optional)`,
    onSubmit: (reason) => act.mutateAsync({ path: `/bookings/${b.id}/cancel`, body: { reason: reason || undefined } }),
  });
  return (
    <View style={s.actions}>
      {canUpdate ? bookingMoves(b.status).map((to) => (
        <SmallButton key={to} title={`Move to ${humanize(to).toLowerCase()}`} disabled={act.isPending} onPress={() => act.mutate({ method: 'put', path: `/bookings/${b.id}/status`, body: { status: to } }, { onError: alertFailure('The status was not changed') })} />
      )) : null}
      {canInvoice ? <SmallButton title="Create invoice" disabled={act.isPending} onPress={() => act.mutate({ path: `/bookings/${b.id}/generate-invoice` }, { onSuccess: (inv) => { if (inv?.id) onInvoice(inv.id); }, onError: alertFailure('The invoice was not created') })} /> : null}
      {canUpdate ? <SmallButton title="Edit" tone="quiet" onPress={() => setEditing(true)} /> : null}
      {canCancel ? <SmallButton title="Cancel booking" tone="danger" onPress={cancel} /> : null}
      {editing ? <EditBookingForm booking={b} onClose={() => setEditing(false)} /> : null}
      {prompt ? <ReasonSheet prompt={prompt} onClose={() => setPrompt(null)} describeError={(e) => describeApiError(e).message} /> : null}
    </View>
  );
}

const bookingDraft = (b: any) => ({
  departure: dayField(b.departureDate), ret: dayField(b.returnDate), notes: b.notes ?? '', travelers: String(bookingTravelers(b)),
  group: (b.groupId ? { id: b.groupId } : null) as any | null, pkg: (b.package ?? null) as any | null,
});

function EditBookingForm({ booking: opened, onClose }: { booking: any; onClose: () => void }) {
  const { d, setD, item: b, version, error, setError, fail, saved, notice } = useEditForm(opened, bookingDraft, `/bookings/${opened.id}`);
  const profile = useAuthStore((st) => st.profile);
  const canGroups = hasCapability(profile, 'crm:pilgrim:read');
  const canPackages = hasCapability(profile, 'booking:package:read');
  const groupNow = useApiGet<any>(`/groups/${b.groupId}`, undefined, canGroups && !!b.groupId);
  const packages = useApiGet<any>('/packages', undefined, canPackages);
  const save = useApiAction('bookings', 'groups', 'get');
  // The booking carries only the id of its group, so the name is read separately.
  const groupShown = d.group && !d.group.name ? { ...d.group, name: groupNow.data?.id === d.group.id ? groupNow.data.name : 'Current group' } : d.group;
  const submit = async () => {
    const result = bookingEditBody(d, b);
    if ('problem' in result) return setError(result.problem);
    setError(null);
    let now = b;
    const put = async (path: string, body: Record<string, unknown>) => { now = { ...now, ...(await save.mutateAsync({ method: 'put', path: `/bookings/${b.id}${path}`, body })) }; };
    try {
      // First, because this is the save that notices somebody else's change.
      await put('', { ...result.body, rowVersion: version });
      if ((d.group?.id ?? null) !== (b.groupId ?? null)) await put('/assign-group', { groupId: d.group?.id ?? null });
      if (d.pkg && d.pkg.id !== b.package?.id) await put('/assign-package', { packageId: d.pkg.id });
      onClose();
    } catch (e) {
      if (now !== b) saved(now);
      fail(e, now === b ? '' : 'Part of your changes was saved, but not this one. ');
    }
  };
  return (
    <FormSheet title="Edit booking" cta="Save" busy={save.isPending} error={error}
      notice={<EditNotice notice={notice} noun="booking" labels={{ ret: 'Return', travelers: 'Number of travelers', pkg: 'Package' }} describe={{ group: (g) => (g ? (groupNow.data?.id === g.id ? groupNow.data.name : 'another group') : 'no group') }} />} onClose={onClose} onSubmit={() => void submit()}>
      <Field label="Departure (YYYY-MM-DD)" value={d.departure} onChangeText={(departure) => setD((x) => ({ ...x, departure }))} keyboardType="numbers-and-punctuation" />
      <Field label="Return (YYYY-MM-DD)" value={d.ret} onChangeText={(ret) => setD((x) => ({ ...x, ret }))} keyboardType="numbers-and-punctuation" />
      <Field label="Number of travelers (seats held in the package)" value={d.travelers} onChangeText={(travelers) => setD((x) => ({ ...x, travelers }))} keyboardType="number-pad" />
      {canGroups ? <GroupPicker value={groupShown} onChange={(group) => setD((x) => ({ ...x, group }))} /> : null}
      {canPackages ? <RecordPicker label="Package" value={d.pkg} onChange={(pkg) => setD((x) => ({ ...x, pkg }))} items={packagesOf(packages.data)} disabled={!packages.data} empty="No packages yet" describe={describePackage} /> : null}
      <Text style={s.hint}>Changing the package does not change the total, which was fixed when the booking was made.</Text>
      <Field label="Notes" value={d.notes} onChangeText={(notes) => setD((x) => ({ ...x, notes }))} multiline maxLength={5000} />
    </FormSheet>
  );
}

export function AddTravelerForm({ booking: b, onClose }: { booking: any; onClose: () => void }) {
  const [traveler, setTraveler] = useState<any | null>(null);
  const [error, setError] = useState<string | null>(null);
  const add = useApiAction('bookings', 'pilgrims');
  const submit = () => {
    if (!traveler) return setError('Choose a traveler.');
    add.mutate({ path: `/bookings/${b.id}/pilgrims`, body: { pilgrimId: traveler.id } }, { onSuccess: onClose, onError: (e) => setError(describeApiError(e).message) });
  };
  return (
    <FormSheet title="Add traveler" cta="Add" busy={add.isPending} error={error} onClose={onClose} onSubmit={submit}>
      <TravelerPicker value={traveler} onChange={setTraveler} exclude={(b.pilgrims ?? []).map((p: any) => p.pilgrimId)} />
    </FormSheet>
  );
}

export function RemoveTraveler({ booking: b, pilgrimId, name }: { booking: any; pilgrimId: string; name: string }) {
  const remove = useApiAction('bookings', 'pilgrims');
  return <SmallButton title="Remove" label={`Remove ${name} from the booking`} tone="danger" busy={remove.isPending} onPress={() => confirmAction('Remove this traveler?', `${name} is taken off this booking. Their record stays.`, 'Remove', () => remove.mutate({ method: 'delete', path: `/bookings/${b.id}/pilgrims/${pilgrimId}` }, { onError: alertFailure('The traveler was not removed') }))} />;
}

const s = StyleSheet.create({
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm, marginTop: spacing.md },
  hint: { fontSize: fontSize.xs, color: colors.gray500, lineHeight: 17 },
  total: { fontSize: fontSize.base, fontWeight: '700', color: colors.gray900 },
});
