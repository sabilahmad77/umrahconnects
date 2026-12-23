import { useState } from 'react';
import { StyleSheet } from 'react-native';
import { SmallButton } from '@/components/Actions';
import { ChipPicker, FormSheet } from '@/components/Forms';
import { ErrorState } from '@/components/States';
import { Text } from '@/components/Type';
import { Card } from '@/components/UI';
import { useApiAction, useInvoiceTraveler } from '@/hooks/use-api';
import { describeApiError } from '@/lib/api';
import { useAuthStore } from '@/lib/auth-store';
import { hasCapability } from '@/lib/pure/access';
import { canChooseTraveler, travelerNote } from '@/lib/pure/operations';
import { colors, fontSize, spacing } from '@/lib/theme';

/** Which traveler sees this invoice in their own account, and the choice of one for a booking with several. */
export function InvoiceTraveler({ invoice: inv }: { invoice: any }) {
  const profile = useAuthStore((st) => st.profile);
  const shown = inv.type === 'CUSTOMER' && !!(inv.bookingId || inv.pilgrimId) && hasCapability(profile, 'booking:booking:read');
  const query = useInvoiceTraveler(inv.id, shown);
  const save = useApiAction('finance');
  const [picked, setPicked] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  if (!shown || query.isLoading) return null;
  const t = query.data;
  const names = new Map((t?.choices ?? []).map((c) => [c.id, c.name]));
  const submit = () => {
    setError(null);
    save.mutate({ method: 'put', path: `/finance/invoices/${inv.id}`, body: { pilgrimId: picked || null, rowVersion: inv.rowVersion } }, {
      onSuccess: () => setPicked(null), onError: (e) => setError(describeApiError(e).message),
    });
  };
  return (
    <Card>
      <Text style={s.section}>Traveler who sees this invoice</Text>
      {!t ? <ErrorState compact error={query.error} onRetry={() => void query.refetch()} /> : (
        <>
          <Text style={s.meta}>{travelerNote(t, String(inv.status))}</Text>
          {hasCapability(profile, 'finance:invoice:create') && canChooseTraveler(t)
            ? <SmallButton title="Choose traveler" tone="quiet" onPress={() => { setError(null); setPicked(t.chosen ? (t.traveler?.id ?? '') : ''); }} /> : null}
        </>
      )}
      {t && picked !== null ? (
        <FormSheet title="Choose traveler" cta="Save" busy={save.isPending} error={error} onClose={() => setPicked(null)} onSubmit={submit}>
          <Text style={s.meta}>They see the amounts and lines in their own account, never your notes. If their account is linked, they are told once, in the app and by email, when the invoice is issued.</Text>
          <ChipPicker label="Traveler" options={['', ...names.keys()]} value={picked} onChange={setPicked} format={(id) => names.get(id) ?? 'Nobody chosen'} />
        </FormSheet>
      ) : null}
    </Card>
  );
}

const s = StyleSheet.create({
  section: { fontSize: fontSize.base, fontWeight: '700', color: colors.gray800, marginBottom: spacing.xs },
  meta: { fontSize: fontSize.xs, color: colors.gray500, marginBottom: spacing.sm, lineHeight: 17 },
});
