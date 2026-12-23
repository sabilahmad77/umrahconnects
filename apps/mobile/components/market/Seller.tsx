import { useState } from 'react';
import { ActivityIndicator, Alert, Linking, StyleSheet, View } from 'react-native';
import { alertFailure, confirmAction, SmallButton } from '@/components/Actions';
import { ChipPicker, Field, FormSheet, ReasonSheet } from '@/components/Forms';
import { ErrorState } from '@/components/States';
import { Text } from '@/components/Type';
import { Card, StatusBadge } from '@/components/UI';
import { useApiAction, useApiGet } from '@/hooks/use-api';
import { describeApiError } from '@/lib/api';
import { useAuthStore } from '@/lib/auth-store';
import { dayField, dayRange, endOfDay, showDay, todayLocal, typedDay } from '@/lib/pure/dates';
import { humanize } from '@/lib/pure/documents';
import { LISTING_STATUS, listingMoves, quoteActions } from '@/lib/pure/listings';
import { formatMoney, toCents } from '@/lib/pure/payments';
import { colors, font, fontSize, spacing } from '@/lib/theme';

type Tone = 'gray' | 'green' | 'yellow' | 'red' | 'blue';
const LISTING_TONE: Record<string, Tone> = { PUBLISHED: 'green', DRAFT: 'gray', PAUSED: 'yellow', ARCHIVED: 'red' };
const QUOTE_TONE: Record<string, Tone> = { ACCEPTED: 'green', REJECTED: 'red', OFFERED: 'yellow' };

export function ListingStatus({ listing }: { listing: any }) {
  return listing.moderationStatus === 'TAKEN_DOWN' ? <StatusBadge label="Taken down by the platform" tone="red" />
    : <StatusBadge label={LISTING_STATUS[listing.status] ?? humanize(listing.status)} tone={LISTING_TONE[listing.status] ?? 'gray'} />;
}

/** The status changes the server allows the seller. */
export function ListingMoves({ listing }: { listing: any }) {
  const act = useApiAction('get', 'marketplace');
  const go = (to: string) => act.mutate(
    to === 'ARCHIVED' ? { method: 'delete', path: `/marketplace/listings/${listing.id}` } : { method: 'put', path: `/marketplace/listings/${listing.id}`, body: { status: to } },
    { onError: alertFailure('The status was not changed') },
  );
  if (listing.moderationStatus === 'TAKEN_DOWN') return <Text style={s.meta}>{listing.moderationReason ? `Reason: ${listing.moderationReason}. ` : ''}Only the platform can restore this listing.</Text>;
  return (
    <View style={s.actions}>
      {listingMoves(listing).map(({ to, label }) => (
        <SmallButton key={to} title={label} label={`${label} ${listing.name}`} tone={to === 'PUBLISHED' ? 'primary' : to === 'ARCHIVED' ? 'danger' : 'quiet'} disabled={act.isPending}
          onPress={() => (to === 'ARCHIVED' ? confirmAction(`Archive ${listing.name}?`, 'It leaves the marketplace at once. Its inquiries, quotes and bookings stay, and you can restore it as a draft.', 'Archive', () => go(to)) : go(to))} />
      ))}
    </View>
  );
}

/** Questions travelers sent about one listing. A customer with an account is notified of the answer; anyone else is reached by the contact details they left. */
export function Inquiries({ listingId }: { listingId: string }) {
  const list = useApiGet<any[]>(`/marketplace/listings/${listingId}/inquiries`);
  const act = useApiAction('get');
  const [answering, setAnswering] = useState<any | null>(null);
  const contact = (url: string) => void Linking.openURL(url).catch(() => Alert.alert('Could not open this', 'No app on this device can open it.'));
  if (list.isLoading) return <ActivityIndicator color={colors.brand500} />;
  if (!list.data) return <ErrorState error={list.error} onRetry={() => void list.refetch()} compact />;
  if (!list.data.length) return <Text style={s.meta}>No inquiries yet.</Text>;
  return (
    <View style={{ gap: spacing.sm }}>
      {list.data.map((q) => (
        <Card key={q.id} style={{ gap: 4 }}>
          <View style={s.head}><Text style={s.name}>{q.fromName || 'Customer'}</Text><StatusBadge label={humanize(q.status)} tone={q.status === 'NEW' ? 'yellow' : 'green'} /></View>
          <Text style={s.meta}>{[q.partySize ? `${q.partySize} people` : null, dayRange(q.startDate, q.endDate), showDay(q.createdAt)].filter(Boolean).join(' · ')}</Text>
          <Text style={s.body}>{q.message}</Text>
          {q.response ? <Text style={s.body}>Your answer: {q.response}</Text> : null}
          <View style={s.actions}>
            {q.fromPhone ? <SmallButton title="Call" label={`Call ${q.fromPhone}`} tone="quiet" onPress={() => contact(`tel:${q.fromPhone}`)} /> : null}
            {q.fromEmail ? <SmallButton title="Email" label={`Email ${q.fromEmail}`} tone="quiet" onPress={() => contact(`mailto:${q.fromEmail}`)} /> : null}
            <SmallButton title={q.response ? 'Change answer' : 'Record answer'} onPress={() => setAnswering(q)} />
          </View>
        </Card>
      ))}
      {answering ? (
        <ReasonSheet onClose={() => setAnswering(null)} describeError={(e) => describeApiError(e).message}
          prompt={{ title: 'Record your answer', label: answering.fromUserId ? 'Answer (the customer is notified in the app)' : 'Answer (kept on the inquiry; call or email the customer to tell them)', cta: 'Save', minLength: 1, onSubmit: (response) => act.mutateAsync({ method: 'put', path: `/marketplace/inquiries/${answering.id}`, body: { response } }) }} />
      ) : null}
    </View>
  );
}

/** Quotes the organization asked for, or was asked for. */
export function Quotes({ incoming, listingId }: { incoming: boolean; listingId?: string }) {
  const list = useApiGet<any[]>(incoming ? '/marketplace/quotes/incoming' : '/marketplace/quotes');
  const act = useApiAction('get');
  const [pricing, setPricing] = useState<any | null>(null);
  if (list.isLoading) return <ActivityIndicator color={colors.brand500} />;
  if (!list.data) return <ErrorState error={list.error} onRetry={() => void list.refetch()} compact />;
  const items = listingId ? list.data.filter((q) => q.listing?.id === listingId) : list.data;
  if (!items.length) return <Text style={s.meta}>{incoming ? 'No quote requests yet.' : 'Open a listing and choose Request a quote.'}</Text>;
  const decide = (q: any, decision: 'accept' | 'reject') => act.mutate({ method: 'put', path: `/marketplace/quotes/${q.id}/${decision}`, body: decision === 'accept' ? { offeredPriceCents: q.offeredPriceCents } : undefined }, { onError: alertFailure('The quote was not changed') });
  return (
    <View style={{ gap: spacing.sm }}>
      {items.map((q) => {
        const can = quoteActions(q);
        const r = q.requirements ?? {};
        return (
          <Card key={q.id} style={{ gap: 4 }}>
            <View style={s.head}><Text style={s.name}>{incoming ? q.requesterName ?? 'An organization' : q.listing?.name ?? 'Listing'}</Text><StatusBadge label={humanize(q.status)} tone={QUOTE_TONE[q.status] ?? 'gray'} /></View>
            <Text style={s.meta}>{[incoming ? q.listing?.name : q.vendor?.name, r.pax ? `${r.pax} people` : null, dayRange(r.startDate, r.endDate)].filter(Boolean).join(' · ')}</Text>
            {r.text ? <Text style={s.body}>{r.text}</Text> : null}
            {q.offeredPriceCents != null ? <Text style={s.name}>{incoming ? 'Your price: ' : 'Offered: '}{formatMoney(q.offeredPriceCents, q.currency)}</Text> : null}
            {q.validUntil ? <Text style={s.meta}>{can.expired ? 'Expired' : 'Valid until'} {new Date(q.validUntil).toLocaleDateString()}</Text> : null}
            {q.notes ? <Text style={s.meta}>{q.notes}</Text> : null}
            {q.status === 'ACCEPTED' ? <Text style={s.meta}>Accepted. No booking is made here: agree the details and payment with the other organization.</Text> : null}
            <View style={s.actions}>
              {incoming ? (can.price ? <SmallButton title={q.status === 'OFFERED' ? 'Change price' : 'Send a price'} onPress={() => setPricing(q)} /> : null) : (
                <>
                  {can.decline ? <SmallButton title={can.decline} tone="quiet" disabled={act.isPending} onPress={() => decide(q, 'reject')} /> : null}
                  {can.accept ? <SmallButton title="Accept" disabled={act.isPending} onPress={() => decide(q, 'accept')} /> : null}
                </>
              )}
            </View>
          </Card>
        );
      })}
      {pricing ? <PriceSheet quote={pricing} onClose={() => setPricing(null)} /> : null}
    </View>
  );
}

function PriceSheet({ quote, onClose }: { quote: any; onClose: () => void }) {
  const act = useApiAction('get');
  const [price, setPrice] = useState(quote.offeredPriceCents ? (quote.offeredPriceCents / 100).toFixed(2) : '');
  const [until, setUntil] = useState(dayField(quote.validUntil));
  const [notes, setNotes] = useState(quote.notes ?? '');
  const [error, setError] = useState<string | null>(null);
  const submit = () => {
    const cents = toCents(price);
    const day = typedDay(until);
    if (!cents) return setError('Enter a price greater than zero, with at most two decimals.');
    if (day === null) return setError('Enter the date as YYYY-MM-DD.');
    if (day && day < todayLocal()) return setError('The valid until date has already passed.');
    setError(null);
    const validUntil = day ? endOfDay(day) : undefined;
    act.mutate({ method: 'put', path: `/marketplace/quotes/${quote.id}`, body: { offeredPriceCents: cents, validUntil, notes: notes.trim() || undefined } }, { onSuccess: onClose, onError: (e) => setError(describeApiError(e).message) });
  };
  return (
    <FormSheet title="Send a price" cta="Send" busy={act.isPending} error={error} onClose={onClose} onSubmit={submit}>
      <Field label={`Price in ${quote.currency ?? 'SAR'}`} value={price} onChangeText={setPrice} keyboardType="decimal-pad" />
      <Field label="Valid until (optional)" value={until} onChangeText={setUntil} placeholder="YYYY-MM-DD" keyboardType="numbers-and-punctuation" />
      <Field label="Notes (optional)" value={notes} onChangeText={setNotes} multiline maxLength={5000} />
    </FormSheet>
  );
}

const VENDOR_TYPES: Record<string, string> = { HOTEL: 'Hotel', TRANSPORT: 'Transport', VISA_AGENT: 'Visa agent', GUIDE: 'Guide', CATERING: 'Catering', OTHER: 'Other' };
const VENDOR_TYPE_OF: Record<string, string> = { VENDOR_HOTEL: 'HOTEL', VENDOR_TRANSPORT: 'TRANSPORT', VENDOR_VISA: 'VISA_AGENT', VENDOR_GUIDE: 'GUIDE', VENDOR_CATERING: 'CATERING' };

/** The name travelers see on the organization's listings. Contact details stay private. */
export function SellerProfileSheet({ onClose }: { onClose: () => void }) {
  const profile = useAuthStore((st) => st.profile);
  const act = useApiAction('get', 'marketplace');
  const [form, setForm] = useState({ name: profile?.tenant?.name ?? '', type: VENDOR_TYPE_OF[profile?.tenantType ?? ''] ?? 'OTHER', city: '', email: profile?.email ?? '', phone: '', description: '' });
  const [error, setError] = useState<string | null>(null);
  const set = (key: keyof typeof form) => (value: string) => setForm((f) => ({ ...f, [key]: value }));
  const submit = () => {
    if (!form.name.trim()) return setError('Enter the name travelers should see.');
    setError(null);
    const body = Object.fromEntries(Object.entries(form).map(([k, v]) => [k, v.trim()]).filter(([, v]) => v));
    act.mutate({ path: '/marketplace/vendors', body }, { onSuccess: onClose, onError: (e) => setError(describeApiError(e).message) });
  };
  return (
    <FormSheet title="Seller profile" cta="Create" busy={act.isPending} error={error} onClose={onClose} onSubmit={submit}>
      <Field label="Name shown on listings" value={form.name} onChangeText={set('name')} maxLength={255} />
      <ChipPicker label="Type" options={Object.keys(VENDOR_TYPES)} value={form.type} onChange={set('type')} format={(t) => VENDOR_TYPES[t]} />
      <Field label="City" value={form.city} onChangeText={set('city')} maxLength={100} />
      <Field label="Contact email (private)" value={form.email} onChangeText={set('email')} keyboardType="email-address" autoCapitalize="none" maxLength={255} />
      <Field label="Contact phone (private)" value={form.phone} onChangeText={set('phone')} keyboardType="phone-pad" maxLength={30} />
      <Field label="About the seller" value={form.description} onChangeText={set('description')} multiline maxLength={5000} />
    </FormSheet>
  );
}

const s = StyleSheet.create({
  head: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: spacing.sm },
  name: { flexShrink: 1, fontSize: fontSize.sm, fontFamily: font.headingSemi, color: colors.gray900 },
  meta: { fontSize: fontSize.xs, color: colors.gray500, lineHeight: 17 },
  body: { fontSize: fontSize.sm, color: colors.gray700, lineHeight: 20 },
  actions: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'flex-end', gap: spacing.sm, marginTop: 4 },
});
