import { useRef, useState } from 'react';
import { Alert, StyleSheet, View } from 'react-native';
import { useRouter } from 'expo-router';
import { Field, FormSheet } from '@/components/Forms';
import { Text } from '@/components/Type';
import { useApiAction, useApiGet, useRequestListingBooking } from '@/hooks/use-api';
import { describeApiError } from '@/lib/api';
import { useAuthStore } from '@/lib/auth-store';
import { displayName } from '@/lib/pure/access';
import { showDay, typedDay } from '@/lib/pure/dates';
import { bookingTotalCents } from '@/lib/pure/listings';
import { formatMoney } from '@/lib/pure/payments';
import { colors, fontSize, spacing } from '@/lib/theme';

export type BuyerAsk = 'book' | 'inquire' | 'quote';

const COPY: Record<BuyerAsk, { title: string; cta: string }> = {
  book: { title: 'Request a booking', cta: 'Request' },
  inquire: { title: 'Send an inquiry', cta: 'Send' },
  quote: { title: 'Request a quote', cta: 'Request' },
};

/**
 * The three things a buyer can ask of a seller. The server checks the listing and decides the
 * total of a booking; nothing here takes a payment.
 */
export function BuyerSheet({ ask, listing, canSeeBookings, onClose }: { ask: BuyerAsk; listing: any; canSeeBookings: boolean; onClose: () => void }) {
  const router = useRouter();
  const profile = useAuthStore((st) => st.profile);
  const [name, setName] = useState(displayName(profile));
  const [email, setEmail] = useState(profile?.email ?? '');
  const [phone, setPhone] = useState('');
  const [people, setPeople] = useState(ask === 'book' ? '1' : '');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [message, setMessage] = useState('');
  const [error, setError] = useState<string | null>(null);
  const send = useApiAction('get', 'marketplace');
  const book = useRequestListingBooking();
  // A second tap before the first answer must not send a second request; a retry of the same
  // booking reuses its key, so the server answers it once.
  const inFlight = useRef(false);
  const attempt = useRef<{ body: string; key: string } | null>(null);
  const size = people.trim() ? Number(people) : undefined;

  const submit = async () => {
    if (inFlight.current) return;
    setError(null);
    const startDate = typedDay(from);
    const endDate = typedDay(to);
    if (size !== undefined && (!Number.isInteger(size) || size < 1)) return setError('Number of people must be a whole number of at least 1.');
    if (startDate === null || endDate === null) return setError('Enter dates as YYYY-MM-DD.');
    if (endDate && !startDate) return setError('Enter a start date as well.');
    if (startDate && endDate && endDate < startDate) return setError('The end date cannot be before the start date.');
    if (ask === 'book' && size === undefined) return setError('Enter how many people are travelling.');
    if (ask === 'book' && !startDate) return setError('Enter a start date.');
    if (ask !== 'quote' && !name.trim()) return setError('Enter your name.');
    if (ask === 'inquire' && !message.trim()) return setError('Write your question for the seller.');
    const text = message.trim() || undefined;
    inFlight.current = true;
    try {
      if (ask === 'book') {
        const vars = { listingId: listing.id, customerName: name.trim(), customerEmail: email.trim() || undefined, customerPhone: phone.trim() || undefined, partySize: size, startDate, endDate, notes: text };
        const body = JSON.stringify(vars);
        if (attempt.current?.body !== body) attempt.current = { body, key: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}${Math.random().toString(36).slice(2)}` };
        const booking = await book.mutateAsync({ ...vars, idempotencyKey: attempt.current.key });
        onClose();
        Alert.alert('Booking requested', `Total: ${formatMoney(booking?.totalAmountCents, booking?.currency ?? listing.currency)}. The seller now confirms it; nothing has been charged.`, [
          ...(canSeeBookings ? [{ text: 'View my bookings', onPress: () => router.push('/my-bookings') }] : []),
          { text: 'OK' },
        ]);
        return;
      }
      if (ask === 'inquire') {
        await send.mutateAsync({ path: `/marketplace/listings/${listing.id}/inquiries`, body: { name: name.trim(), email: email.trim() || undefined, phone: phone.trim() || undefined, partySize: size, startDate, endDate, message: text } });
        onClose();
        Alert.alert('Inquiry sent', email.trim() || phone.trim() ? 'The seller can answer using the contact details you gave.' : 'The seller has your question.');
        return;
      }
      await send.mutateAsync({ path: '/marketplace/quotes', body: { listingId: listing.id, requestedPax: size, startDate, endDate, requirements: text } });
      onClose();
      Alert.alert('Quote requested', 'Follow it under My listings and quotes.');
    } catch (e) {
      setError(describeApiError(e).message);
    } finally {
      inFlight.current = false;
    }
  };

  const total = ask === 'book' && size !== undefined ? bookingTotalCents(listing, size) : null;
  return (
    <FormSheet title={COPY[ask].title} cta={COPY[ask].cta} busy={send.isPending || book.isPending} error={error} onClose={onClose} onSubmit={() => void submit()}>
      <Text style={s.name}>{listing.name}</Text>
      {ask === 'quote' ? null : (
        <>
          <Field label={ask === 'book' ? 'Name on the booking' : 'Your name'} value={name} onChangeText={setName} autoComplete="name" maxLength={200} />
          <Field label="Email" value={email} onChangeText={setEmail} keyboardType="email-address" autoCapitalize="none" autoComplete="email" maxLength={255} />
          <Field label="Phone (optional)" value={phone} onChangeText={setPhone} keyboardType="phone-pad" autoComplete="tel" maxLength={40} />
        </>
      )}
      <Field label={ask === 'book' ? 'Number of people' : 'Number of people (optional)'} value={people} onChangeText={setPeople} keyboardType="number-pad" />
      <Field label={ask === 'book' ? 'Start date' : 'Start date (optional)'} value={from} onChangeText={setFrom} placeholder="YYYY-MM-DD" keyboardType="numbers-and-punctuation" autoCapitalize="none" />
      <Field label="End date (optional)" value={to} onChangeText={setTo} placeholder="YYYY-MM-DD" keyboardType="numbers-and-punctuation" autoCapitalize="none" />
      <Field label={ask === 'book' ? 'Notes for the seller (optional)' : ask === 'inquire' ? 'Your question' : 'What you need'} value={message} onChangeText={setMessage} multiline maxLength={ask === 'book' ? 2000 : 5000} />
      {ask === 'book' ? <Text style={s.note}>Total: {total === null ? '—' : formatMoney(total, listing.currency)}. The server confirms it from the listing price. You are not charged now.</Text> : null}
    </FormSheet>
  );
}

/** What this person asked about the listing, with the seller's answers. */
export function MyInquiries({ listingId }: { listingId: string }) {
  const sent = useApiGet<any[]>('/marketplace/inquiries/mine');
  const mine = (sent.data ?? []).filter((q) => q.listingId === listingId);
  if (!mine.length) return null;
  return (
    <View style={{ gap: spacing.sm, marginTop: spacing.sm }}>
      <Text style={s.name}>Your inquiries</Text>
      {mine.map((q) => (
        <View key={q.id} style={s.inquiry}>
          <Text style={s.note}>{showDay(q.createdAt)}</Text>
          <Text style={s.text}>{q.message}</Text>
          <Text style={s.text}>{q.response ? `Answer: ${q.response}` : 'No answer yet.'}</Text>
        </View>
      ))}
    </View>
  );
}

const s = StyleSheet.create({
  inquiry: { gap: 4, paddingTop: spacing.sm, borderTopWidth: 1, borderTopColor: colors.gray100 },
  text: { fontSize: fontSize.sm, color: colors.gray800, lineHeight: 20 },
  name: { fontSize: fontSize.base, color: colors.gray800, fontWeight: '600' },
  note: { fontSize: fontSize.sm, color: colors.gray600, lineHeight: 20 },
});
