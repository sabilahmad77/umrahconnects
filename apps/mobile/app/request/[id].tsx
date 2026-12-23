import { useState } from 'react';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { Alert, Linking, RefreshControl, ScrollView, StyleSheet, View } from 'react-native';
import { Button, Card, Skeleton, StatusBadge } from '@/components/UI';
import { ErrorState, RequireModule, useRefresh } from '@/components/States';
import { Field, FormSheet, ReasonSheet, type ReasonPrompt } from '@/components/Forms';
import { SmallButton } from '@/components/Actions';
import { RoutePicker, VehiclePicker } from '@/components/ops/pickers';
import { useApiAction, useCloseRequest, useRequestDetail, useRequestOfferAction, useSubmitOffer } from '@/hooks/use-api';
import { describeApiError } from '@/lib/api';
import { useAuthStore } from '@/lib/auth-store';
import { hasCapability } from '@/lib/pure/access';
import { acceptBody, acceptNotice, contactView, offerNotice, phoneLink } from '@/lib/pure/contact';
import { dayRange, endOfDay, momentFields, showMoment, todayLocal } from '@/lib/pure/dates';
import { humanize, isIsoDate } from '@/lib/pure/documents';
import { scheduleBody } from '@/lib/pure/operations';
import { budgetText, formatMoney, toCents } from '@/lib/pure/payments';
import { acceptOfferSummary, conversionLink, requestActions } from '@/lib/pure/workflow';
import { colors, fontSize, page, radius, spacing } from '@/lib/theme';
import { OFFER_STATUS_TONE, REQUEST_STATUS_TONE } from '../requests';
import { Text } from '@/components/Type';

const date = (v?: string | null) => (v ? new Date(v).toLocaleDateString() : '—');

export default function RequestRoute() {
  return <RequireModule module="requests"><RequestDetail /></RequireModule>;
}

/** One marketplace request. The server decides what this account sees: a provider gets only its own offers. */
function RequestDetail() {
  const { id: rawId } = useLocalSearchParams<{ id: string }>();
  const id = typeof rawId === 'string' ? rawId : undefined;
  const profile = useAuthStore((st) => st.profile);
  const router = useRouter();
  const detail = useRequestDetail(id);
  const offerAction = useRequestOfferAction();
  const close = useCloseRequest();
  const { refreshing, onRefresh } = useRefresh(detail);
  const [busy, setBusy] = useState<string | null>(null);
  const [offering, setOffering] = useState(false);
  const [scheduling, setScheduling] = useState<any | null>(null);
  const [prompt, setPrompt] = useState<ReasonPrompt | null>(null);
  const r = detail.data;
  const offers: any[] = Array.isArray(r?.offers) ? r.offers : [];
  const can = r ? requestActions(r, { id: profile?.id, tenantId: profile?.tenantId, canManageListings: hasCapability(profile, 'marketplace:listing:manage'), canScheduleTrips: hasCapability(profile, 'transport:vehicle:read') }) : null;

  const booked = can ? conversionLink(r?.requirements?._conversion, can.isOwner) : null;

  const contact = can ? contactView(r?.contact, can.isOwner) : null;
  const open = (url: string) => void Linking.openURL(url).catch(() => Alert.alert('Could not open this', 'No app on this device can open it.'));

  const run = async (key: string, fn: () => Promise<unknown>, failure: string) => {
    setBusy(key);
    try { await fn(); } catch (e) { Alert.alert(failure, describeApiError(e).message); } finally { setBusy(null); }
  };

  return (
    <ScrollView
      keyboardShouldPersistTaps="handled"
      style={{ backgroundColor: colors.gray50 }}
      contentContainerStyle={{ ...page, padding: spacing.lg, gap: spacing.md, paddingBottom: spacing['3xl'] }}
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} />}
    >
      {detail.isLoading ? <Skeleton h={160} style={{ borderRadius: radius.xl }} />
        : detail.isError ? <ErrorState error={detail.error} onRetry={() => void detail.refetch()} />
        : r && can && id ? (
          <>
            <Card>
              <View style={s.head}>
                <Text style={[s.title, { flex: 1 }]}>{r.title}</Text>
                <StatusBadge label={humanize(r.status)} tone={REQUEST_STATUS_TONE[r.status] ?? 'gray'} />
              </View>
              {r.description ? <Text style={s.body}>{r.description}</Text> : null}
              <Row label="Service" value={humanize(r.serviceType)} />
              <Row label="City" value={r.city ?? '—'} />
              <Row label="Travelers" value={r.travelers != null ? String(r.travelers) : '—'} />
              <Row label="Dates" value={dayRange(r.dateFrom, r.dateTo) || '—'} />
              <Row label="Budget" value={budgetText(r.budgetMinCents, r.budgetMaxCents, r.currency)} />
              {r.trip ? <Row label="Pickup" value={showMoment(r.trip.scheduledAt)} /> : null}
              {r.trip ? <Row label="Vehicle" value={r.trip.vehicle?.plateNumber ?? '—'} /> : null}
              {r.trip ? <Row label="Trip" value={humanize(r.trip.status)} />
                : r.requirements?._conversion ? <Text style={s.done}>Converted on {date((r.requirements._conversion as any).at)}.</Text> : null}
              {r.requirements?._conversion && can.isOwner && r.serviceType === 'VISA' ? <Text style={s.meta}>The agency now prepares the visa application and needs the passport details of each applicant.</Text> : null}
              {booked ? <View style={{ alignItems: 'flex-start', marginTop: spacing.sm }}><SmallButton title={booked.label} onPress={() => router.push(booked.route as any)} /></View> : null}
              {can.close ? (
                <View style={{ marginTop: spacing.md }}>
                  <Button title="Close this request" variant="secondary" loading={busy === 'CLOSE'} disabled={!!busy} onPress={() => Alert.alert('Close this request?', 'Providers can no longer send offers.', [
                    { text: 'Keep open', style: 'cancel' },
                    { text: 'Close request', style: 'destructive', onPress: () => void run('CLOSE', () => close.mutateAsync(id), 'Could not close this request') },
                  ])} />
                </View>
              ) : null}
            </Card>

            {contact ? (
              <Card>
                <Text style={s.section}>{contact.title}</Text>
                {contact.name ? <Row label="Name" value={contact.name} /> : null}
                {contact.phone ? <Row label="Phone" value={contact.phone} /> : null}
                {contact.email ? <Row label="Email" value={contact.email} /> : null}
                {contact.empty ? <Text style={s.meta}>{contact.empty}</Text> : (
                  <View style={{ flexDirection: 'row', gap: spacing.sm, marginTop: spacing.md }}>
                    {contact.phone ? <SmallButton title="Call" onPress={() => open(phoneLink(contact.phone!))} /> : null}
                    {contact.email ? <SmallButton title="Send email" onPress={() => open(`mailto:${contact.email}`)} /> : null}
                  </View>
                )}
              </Card>
            ) : null}

            <Card>
              <Text style={s.section}>{can.isOwner ? `Offers (${offers.length})` : 'Your offers'}</Text>
              {can.makeOffer ? <Button title="Send an offer" onPress={() => setOffering(true)} style={{ marginBottom: spacing.sm }} /> : null}
              {offers.length === 0 ? <Text style={s.meta}>{can.isOwner ? 'No offers yet.' : 'You have not made an offer on this request.'}</Text> : offers.map((o) => (
                <View key={o.id} style={s.offer}>
                  <View style={s.head}>
                    <Text style={[s.offerTitle, { flex: 1 }]}>{o.title}</Text>
                    {can.offerExpired(o) ? <StatusBadge label="Expired" tone="gray" /> : <StatusBadge label={humanize(o.status)} tone={OFFER_STATUS_TONE[o.status] ?? 'gray'} />}
                  </View>
                  {o.seller?.name ? <Text style={s.meta}>{o.seller.name}{o.seller.verified ? ' · verified' : ''}</Text> : null}
                  {o.description ? <Text style={s.body}>{o.description}</Text> : null}
                  <Text style={s.amount}>{formatMoney(o.priceCents, o.currency ?? r.currency)}</Text>
                  {o.validUntil ? <Text style={s.meta}>Valid until {date(o.validUntil)}</Text> : null}
                  {can.decideOffer(o) && acceptNotice(r, o.seller?.name) ? <Text style={s.body}>{acceptNotice(r, o.seller?.name)}</Text> : null}
                  {can.decideOffer(o) ? (
                    <View style={{ flexDirection: 'row', gap: spacing.sm, marginTop: spacing.sm }}>
                      <Button title="Accept" style={{ flex: 1 }} loading={busy === `accept:${o.id}`} disabled={!!busy} onPress={() => Alert.alert('Accept this offer?', acceptOfferSummary(o, r), [
                        { text: 'Cancel', style: 'cancel' },
                        { text: 'Accept offer', onPress: () => void run(`accept:${o.id}`, () => offerAction.mutateAsync({ requestId: id, offerId: o.id, action: 'accept', body: acceptBody(acceptNotice(r, o.seller?.name)) }), 'Could not accept this offer') },
                      ])} />
                      <Button title="Decline" variant="secondary" style={{ flex: 1 }} loading={busy === `reject:${o.id}`} disabled={!!busy} onPress={() => void run(`reject:${o.id}`, () => offerAction.mutateAsync({ requestId: id, offerId: o.id, action: 'reject' }), 'Could not decline this offer')} />
                    </View>
                  ) : null}
                  {can.convertOffer(o) ? (
                    <Button title="Convert to booking" style={{ marginTop: spacing.sm }} disabled={!!busy} onPress={() => setPrompt({
                      title: 'Convert to booking', label: 'Notes for the booking (optional)', cta: 'Create', minLength: 0,
                      onSubmit: (notes) => offerAction.mutateAsync({ requestId: id, offerId: o.id, action: 'convert-to-booking', body: { notes: notes || undefined } }),
                    })} />
                  ) : null}
                  {can.scheduleOffer(o) ? <Button title="Schedule trip" style={{ marginTop: spacing.sm }} disabled={!!busy} onPress={() => setScheduling(o)} /> : null}
                  {can.isOwner && r.serviceType === 'TRANSPORT' && o.status === 'ACCEPTED' && !r.requirements?._conversion ? (
                    <Text style={s.meta}>The provider now schedules the vehicle; you will be notified when the trip is booked.</Text>
                  ) : null}
                </View>
              ))}
            </Card>
          </>
        ) : null}
      {offering && r ? <OfferSheet request={r} onClose={() => setOffering(false)} /> : null}
      {scheduling && r ? <ScheduleSheet request={r} offer={scheduling} onClose={() => setScheduling(null)} /> : null}
      {prompt ? <ReasonSheet prompt={prompt} onClose={() => setPrompt(null)} describeError={(e) => describeApiError(e).message} /> : null}
    </ScrollView>
  );
}

function OfferSheet({ request, onClose }: { request: any; onClose: () => void }) {
  const submitOffer = useSubmitOffer();
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [price, setPrice] = useState('');
  const [validUntil, setValidUntil] = useState('');
  const [error, setError] = useState<string | null>(null);
  const currency = request.currency ?? 'SAR';

  const submit = async () => {
    if (submitOffer.isPending) return;
    setError(null);
    if (!title.trim()) return setError('Give the offer a title.');
    const priceCents = toCents(price);
    if (!priceCents) return setError('Enter a price greater than zero, with at most two decimals.');
    if (validUntil && !isIsoDate(validUntil)) return setError('Use the format YYYY-MM-DD for the date.');
    if (validUntil && validUntil < todayLocal()) return setError('The valid until date has already passed.');
    try {
      await submitOffer.mutateAsync({
        requestId: request.id,
        data: { title: title.trim(), description: description.trim() || undefined, priceCents, currency, validUntil: validUntil ? endOfDay(validUntil) : undefined },
      });
      onClose();
    } catch (e) {
      setError(describeApiError(e).message);
    }
  };

  return (
    <FormSheet title="Send an offer" cta="Send" busy={submitOffer.isPending} error={error} onClose={onClose} onSubmit={() => void submit()}>
      <Field label="Title *" value={title} onChangeText={setTitle} maxLength={200} />
      <Field label="Details" value={description} onChangeText={setDescription} multiline maxLength={5000} />
      <Field label={`Price (${currency}) *`} value={price} onChangeText={setPrice} keyboardType="decimal-pad" />
      <Field label="Valid until (YYYY-MM-DD)" keyboardType="numbers-and-punctuation" value={validUntil} onChangeText={setValidUntil} autoCapitalize="none" autoCorrect={false} />
      {offerNotice(request) ? <Text style={s.meta}>{offerNotice(request)}</Text> : null}
    </FormSheet>
  );
}

/** The provider picks the vehicle and time; the trip then appears under Trips and the traveler is told. */
function ScheduleSheet({ request, offer, onClose }: { request: any; offer: any; onClose: () => void }) {
  const save = useApiAction('marketplace', 'transport', 'picker');
  const [vehicle, setVehicle] = useState<any | null>(null);
  const [route, setRoute] = useState<any | null>(null);
  const [day, setDay] = useState(typeof request.dateFrom === 'string' ? momentFields(request.dateFrom).day : '');
  const [time, setTime] = useState('');
  const [passengers, setPassengers] = useState(String(request.travelers ?? 1));
  const [notes, setNotes] = useState('');
  const [error, setError] = useState<string | null>(null);

  const submit = () => {
    const result = scheduleBody({ vehicle, route, day, time, passengers, notes });
    if ('problem' in result) return setError(result.problem);
    setError(null);
    save.mutate({ path: `/marketplace/requests/${request.id}/offers/${offer.id}/convert-to-booking`, body: result.body }, {
      onSuccess: () => { onClose(); Alert.alert('Trip scheduled', 'It is now in your trips, where you can add a driver.'); },
      onError: (e) => setError(describeApiError(e).message),
    });
  };

  return (
    <FormSheet title="Schedule trip" cta="Schedule" busy={save.isPending} error={error} onClose={onClose} onSubmit={submit}>
      <VehiclePicker value={vehicle} onChange={setVehicle} />
      <RoutePicker value={route} onChange={setRoute} />
      <Field label="Pickup day (YYYY-MM-DD)" value={day} onChangeText={setDay} keyboardType="numbers-and-punctuation" placeholder="2027-01-15" />
      <Field label="Pickup time (24-hour)" value={time} onChangeText={setTime} keyboardType="numbers-and-punctuation" placeholder="14:30" />
      <Field label="Passengers" value={passengers} onChangeText={setPassengers} keyboardType="number-pad" />
      <Field label="Notes" value={notes} onChangeText={setNotes} multiline maxLength={2000} />
    </FormSheet>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <View style={s.row}>
      <Text style={s.label}>{label}</Text>
      <Text style={s.value} numberOfLines={2}>{value}</Text>
    </View>
  );
}

const s = StyleSheet.create({
  head: { flexDirection: 'row', gap: spacing.md, alignItems: 'flex-start' },
  title: { fontSize: fontSize.lg, fontWeight: '700', color: colors.gray900 },
  section: { fontSize: fontSize.base, fontWeight: '700', color: colors.gray800, marginBottom: spacing.sm },
  body: { fontSize: fontSize.sm, color: colors.gray700, lineHeight: 20, marginTop: spacing.sm },
  meta: { fontSize: fontSize.xs, color: colors.gray500, marginTop: 2, lineHeight: 17 },
  row: { flexDirection: 'row', justifyContent: 'space-between', paddingVertical: 8, borderBottomWidth: 1, borderBottomColor: colors.gray100, gap: spacing.md },
  label: { fontSize: fontSize.sm, color: colors.gray500 },
  value: { fontSize: fontSize.sm, color: colors.gray800, fontWeight: '600', flexShrink: 1, textAlign: 'right' },
  done: { fontSize: fontSize.xs, color: colors.green700, backgroundColor: colors.green50, borderRadius: radius.md, padding: spacing.sm, marginTop: spacing.sm },
  offer: { paddingVertical: spacing.md, borderTopWidth: 1, borderTopColor: colors.gray100 },
  offerTitle: { fontSize: fontSize.sm, fontWeight: '700', color: colors.gray900 },
  amount: { fontSize: fontSize.base, fontWeight: '700', color: colors.brand600, marginTop: spacing.sm },
});
