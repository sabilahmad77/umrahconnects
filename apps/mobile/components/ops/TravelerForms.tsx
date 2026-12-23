import { useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { confirmAction, SmallButton } from '@/components/Actions';
import { EditNotice } from '@/components/EditNotice';
import { ChipPicker, Field, FormSheet } from '@/components/Forms';
import { useApiAction } from '@/hooks/use-api';
import { useEditForm } from '@/hooks/use-edit-form';
import { describeApiError } from '@/lib/api';
import { useAuthStore } from '@/lib/auth-store';
import { hasCapability } from '@/lib/pure/access';
import { dayField } from '@/lib/pure/dates';
import { humanize } from '@/lib/pure/documents';
import { newTravelerBody, TRAVELER_STATUSES, travelerBody, type TravelerDraft } from '@/lib/pure/operations';
import { spacing } from '@/lib/theme';

export function NewTravelerForm({ onClose }: { onClose: () => void }) {
  const [d, setD] = useState({ firstName: '', lastName: '', passport: '', birth: '', nationality: '', gender: '', phone: '', email: '' });
  const [error, setError] = useState<string | null>(null);
  const create = useApiAction('pilgrims', 'picker');
  const field = (key: keyof typeof d) => ({ value: d[key], onChangeText: (value: string) => setD((x) => ({ ...x, [key]: value })) });
  const submit = () => {
    const result = newTravelerBody(d);
    if ('problem' in result) return setError(result.problem);
    setError(null);
    create.mutate({ path: '/pilgrims', body: result.body }, { onSuccess: onClose, onError: (e) => setError(describeApiError(e).message) });
  };
  return (
    <FormSheet title="Add traveler" cta="Save" busy={create.isPending} error={error} onClose={onClose} onSubmit={submit}>
      <Field label="First name, as in the passport" {...field('firstName')} />
      <Field label="Last name, as in the passport" {...field('lastName')} />
      <Field label="Passport number" {...field('passport')} autoCapitalize="characters" />
      <Field label="Date of birth (YYYY-MM-DD)" {...field('birth')} keyboardType="numbers-and-punctuation" />
      <Field label="Nationality (2-letter code)" {...field('nationality')} autoCapitalize="characters" maxLength={2} placeholder="PK" />
      <ChipPicker label="Gender" options={['MALE', 'FEMALE']} value={d.gender} onChange={(gender) => setD((x) => ({ ...x, gender }))} format={humanize} />
      <Field label="Phone" {...field('phone')} keyboardType="phone-pad" />
      <Field label="Email" {...field('email')} keyboardType="email-address" autoCapitalize="none" />
    </FormSheet>
  );
}

const TRAVELER_LABELS = {
  firstName: 'First name', lastName: 'Last name', firstNameAr: 'First name in Arabic', lastNameAr: 'Last name in Arabic',
  passport: 'Passport number', passportExpiry: 'Passport expiry', birth: 'Date of birth',
};
const travelerDraft = (p: any): TravelerDraft => ({
  firstName: p.firstNameEn ?? '', lastName: p.lastNameEn ?? '', firstNameAr: p.firstNameAr ?? '', lastNameAr: p.lastNameAr ?? '', passport: p.passportNumber ?? '',
  passportExpiry: dayField(p.passportExpiry), birth: dayField(p.dateOfBirth), nationality: p.nationality ?? '', gender: p.gender ?? '',
  phone: p.phone ?? '', email: p.email ?? '', address: p.address ?? '', status: p.status ?? 'LEAD', notes: p.notes ?? '',
});

export function EditTravelerForm({ traveler: opened, onClose, onRemoved }: { traveler: any; onClose: () => void; onRemoved: () => void }) {
  const canRemove = hasCapability(useAuthStore((st) => st.profile), 'crm:pilgrim:delete');
  const { d, setD, item: p, version, error, setError, fail, notice } = useEditForm(opened, travelerDraft, `/pilgrims/${opened.id}`);
  const action = useApiAction('pilgrims', 'picker', 'get');
  const field = (key: keyof TravelerDraft) => ({ value: d[key], onChangeText: (value: string) => setD((x) => ({ ...x, [key]: value })) });
  const submit = () => {
    const result = travelerBody(d);
    if ('problem' in result) return setError(result.problem);
    setError(null);
    action.mutate({ method: 'put', path: `/pilgrims/${p.id}`, body: { ...result.body, rowVersion: version } }, { onSuccess: onClose, onError: (e) => fail(e) });
  };
  return (
    <FormSheet title="Edit traveler" cta="Save" busy={action.isPending} error={error}
      notice={<EditNotice notice={notice} noun="traveler" labels={TRAVELER_LABELS} describe={{ gender: humanize, status: humanize }} />} onClose={onClose} onSubmit={submit}>
      <Field label="First name" {...field('firstName')} />
      <Field label="Last name" {...field('lastName')} />
      <Field label="First name in Arabic" {...field('firstNameAr')} />
      <Field label="Last name in Arabic" {...field('lastNameAr')} />
      <Field label="Passport number" {...field('passport')} autoCapitalize="characters" />
      <Field label="Passport expiry (YYYY-MM-DD)" {...field('passportExpiry')} keyboardType="numbers-and-punctuation" />
      <Field label="Date of birth (YYYY-MM-DD)" {...field('birth')} keyboardType="numbers-and-punctuation" />
      <Field label="Nationality (2-letter code)" {...field('nationality')} autoCapitalize="characters" maxLength={2} />
      <ChipPicker label="Gender" options={['MALE', 'FEMALE']} value={d.gender} onChange={(gender) => setD((x) => ({ ...x, gender }))} format={humanize} />
      <Field label="Phone" {...field('phone')} keyboardType="phone-pad" />
      <Field label="Email" {...field('email')} keyboardType="email-address" autoCapitalize="none" />
      <Field label="Address" {...field('address')} maxLength={1000} />
      <ChipPicker label="Status" options={TRAVELER_STATUSES} value={d.status} onChange={(status) => setD((x) => ({ ...x, status }))} format={humanize} />
      <Field label="Notes" {...field('notes')} multiline />
      {canRemove ? (
        <View style={s.remove}>
          <SmallButton title="Remove traveler" tone="danger" disabled={action.isPending} onPress={() => confirmAction('Remove this traveler?', 'Their record leaves your list. This cannot be undone in the app.', 'Remove', () => action.mutate({ method: 'delete', path: `/pilgrims/${p.id}` }, { onSuccess: onRemoved, onError: (e) => fail(e) }))} />
        </View>
      ) : null}
    </FormSheet>
  );
}

const s = StyleSheet.create({ remove: { alignItems: 'flex-start', marginTop: spacing.md } });
