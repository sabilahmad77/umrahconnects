import { useState } from 'react';
import { Image, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { X } from 'lucide-react-native';
import { SmallButton } from '@/components/Actions';
import { ChipPicker, Field, FormSheet } from '@/components/Forms';
import { Text } from '@/components/Type';
import { useApiAction, useUploadImage } from '@/hooks/use-api';
import { describeApiError } from '@/lib/api';
import { pickImage } from '@/lib/documents';
import { humanize } from '@/lib/pure/documents';
import { DETAIL_FIELDS, LISTING_CATEGORIES, LISTING_CURRENCIES, listingBody, listingDraft, type ListingDraft, MAX_LISTING_IMAGES, PRICING_MODELS, splitList } from '@/lib/pure/listings';
import { colors, fontSize, radius, spacing } from '@/lib/theme';

/** Creates a draft listing, or edits one. Publishing is a separate step on the listing itself. */
export function ListingForm({ listing, vendors = [], onClose, onSaved }: { listing?: any; vendors?: any[]; onClose: () => void; onSaved?: (listing: any) => void }) {
  const [draft, setDraft] = useState<ListingDraft>(() => listingDraft(listing));
  const [vendorId, setVendorId] = useState<string>(vendors[0]?.id ?? '');
  const [error, setError] = useState<string | null>(null);
  const save = useApiAction('get', 'marketplace');
  const upload = useUploadImage();
  const set = <K extends keyof ListingDraft>(key: K) => (value: ListingDraft[K]) => setDraft((d) => ({ ...d, [key]: value }));
  const setDetail = (key: string, value: string) => setDraft((d) => ({ ...d, details: { ...d.details, [key]: value } }));

  const submit = () => {
    if (upload.isPending) return setError('Wait until the photo has been uploaded.');
    const result = listingBody(draft);
    if ('problem' in result) return setError(result.problem);
    setError(null);
    save.mutate(
      listing ? { method: 'put', path: `/marketplace/listings/${listing.id}`, body: result.body } : { path: '/marketplace/listings', body: { ...result.body, vendorId, status: 'DRAFT' } },
      { onSuccess: (saved) => { onSaved?.(saved); onClose(); }, onError: (e) => setError(describeApiError(e).message) },
    );
  };
  const addPhoto = async () => {
    setError(null);
    try {
      const picked = await pickImage();
      if (picked.kind === 'invalid') return setError(picked.message);
      if (picked.kind !== 'picked') return;
      const { url } = await upload.mutateAsync(picked.file);
      setDraft((d) => ({ ...d, images: [...d.images, url] }));
    } catch (e) {
      setError(describeApiError(e).message);
    }
  };

  return (
    <FormSheet title={listing ? 'Edit listing' : 'New listing'} cta={listing ? 'Save' : 'Save draft'} busy={save.isPending} error={error} onClose={onClose} onSubmit={submit}>
      {!listing && vendors.length > 1 ? <ChipPicker label="Seller profile" options={vendors.map((v) => v.id)} value={vendorId} onChange={setVendorId} format={(id) => vendors.find((v) => v.id === id)?.name ?? id} /> : null}
      <Field label="Title" value={draft.title} onChangeText={set('title')} maxLength={255} placeholder="What you offer" />
      <ChipPicker label="Category" options={Object.keys(LISTING_CATEGORIES)} value={draft.category} onChange={set('category')} format={(c) => LISTING_CATEGORIES[c]} />
      <Field label={`Price in ${draft.currency} (empty for price on request)`} value={draft.price} onChangeText={set('price')} keyboardType="decimal-pad" placeholder="1250.00" />
      <ChipPicker label="Currency" options={LISTING_CURRENCIES} value={draft.currency} onChange={set('currency')} />
      <ChipPicker label="Pricing" options={Object.keys(PRICING_MODELS)} value={draft.pricingModel} onChange={set('pricingModel')} format={(m) => PRICING_MODELS[m]} />
      {['PER_PERSON', 'PER_GROUP'].includes(draft.pricingModel) ? null : <Text style={s.hint}>Travelers cannot book this pricing directly; they send an inquiry instead.</Text>}
      <Field label="City" value={draft.city} onChangeText={set('city')} maxLength={100} placeholder="Makkah" />
      <Field label="Largest party" value={draft.capacity} onChangeText={set('capacity')} keyboardType="number-pad" placeholder="4" />
      {(DETAIL_FIELDS[draft.category] ?? []).map((f) => {
        const value = draft.details[f.key] ?? '';
        if (!f.options) return <Field key={f.key} label={f.label} value={value} onChangeText={(v) => setDetail(f.key, v)} keyboardType={f.kind === 'number' ? 'decimal-pad' : 'default'} />;
        if (!f.multiple) return <ChipPicker key={f.key} label={f.label} options={f.options} value={value} onChange={(v) => setDetail(f.key, v === value ? '' : v)} format={humanize} />;
        const chosen = splitList(value);
        return (
          <View key={f.key} style={s.wrap}>
            <Text style={[s.hint, { width: '100%' }]}>{f.label}</Text>
            {f.options.map((o) => <SmallButton key={o} title={humanize(o)} tone={chosen.includes(o) ? 'primary' : 'quiet'} onPress={() => setDetail(f.key, (chosen.includes(o) ? chosen.filter((c) => c !== o) : [...chosen, o]).join(', '))} />)}
          </View>
        );
      })}
      <Field label="Description" value={draft.description} onChangeText={set('description')} multiline maxLength={10000} />
      <ScrollView horizontal keyboardShouldPersistTaps="handled" showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: spacing.sm }}>
        {draft.images.map((url, i) => (
          <View key={url}>
            <Image source={{ uri: url }} style={s.photo} accessibilityLabel={`Photo ${i + 1}`} />
            <Pressable onPress={() => set('images')(draft.images.filter((x) => x !== url))} hitSlop={8} style={s.remove} accessibilityRole="button" accessibilityLabel={`Remove photo ${i + 1}`}><X color={colors.white} size={14} /></Pressable>
          </View>
        ))}
      </ScrollView>
      <View style={s.wrap}>
        <SmallButton title="Add photo" tone="quiet" busy={upload.isPending} disabled={draft.images.length >= MAX_LISTING_IMAGES} onPress={() => void addPhoto()} />
        <Text style={s.hint}>{draft.images.length} of {MAX_LISTING_IMAGES} photos, up to 5 MB each</Text>
      </View>
    </FormSheet>
  );
}

const s = StyleSheet.create({
  hint: { fontSize: fontSize.xs, color: colors.gray500, lineHeight: 17 },
  wrap: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: spacing.sm },
  photo: { width: 110, height: 80, borderRadius: radius.lg, backgroundColor: colors.gray100 },
  remove: { position: 'absolute', top: 4, right: 4, backgroundColor: 'rgba(0,0,0,0.6)', borderRadius: 12, padding: 4 },
});
