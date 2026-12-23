import { useLocalSearchParams } from 'expo-router';
import { Linking, Pressable, RefreshControl, ScrollView, StyleSheet, View } from 'react-native';
import { Card, EmptyState, Skeleton, StatusBadge } from '@/components/UI';
import { ErrorState, RequireModule, useRefresh } from '@/components/States';
import { Text } from '@/components/Type';
import { useMyInvoice } from '@/hooks/use-api';
import { describeApiError } from '@/lib/api';
import { phoneLink } from '@/lib/pure/contact';
import { showDay } from '@/lib/pure/dates';
import { formatMoney, travelerInvoiceStatus } from '@/lib/pure/payments';
import { colors, fontSize, page, radius, spacing } from '@/lib/theme';

export default function MyInvoiceRoute() {
  return <RequireModule module="myTrips"><MyInvoice /></RequireModule>;
}

/** One invoice issued to the signed-in traveler (GET /travelers/me/invoices/:id). Nothing here can be changed or paid. */
function MyInvoice() {
  const { id: rawId } = useLocalSearchParams<{ id: string }>();
  const invoice = useMyInvoice(typeof rawId === 'string' ? rawId : undefined);
  const { refreshing, onRefresh } = useRefresh(invoice);
  const inv = invoice.data;
  const money = (cents: number | null) => (cents === null ? '—' : formatMoney(cents, inv?.currency));
  const status = inv ? travelerInvoiceStatus(inv) : null;

  return (
    <ScrollView
      keyboardShouldPersistTaps="handled"
      style={{ backgroundColor: colors.gray50 }}
      contentContainerStyle={{ ...page, padding: spacing.lg, gap: spacing.md, paddingBottom: spacing['3xl'] }}
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} />}
    >
      {invoice.isLoading ? <Skeleton h={180} style={{ borderRadius: radius.xl }} />
        // Reached from a notification or email about an invoice that has since been cancelled or changed.
        : invoice.isError && describeApiError(invoice.error).kind === 'notFound'
          ? <EmptyState title="This invoice is not available" subtitle="It may have been cancelled or changed since you were told about it. Ask the organization that sent it." />
        : invoice.isError ? <ErrorState error={invoice.error} onRetry={() => void invoice.refetch()} />
        : inv && status ? (
          <>
            <Card>
              <View style={s.head}>
                <View style={{ flex: 1 }}>
                  <Text style={s.title} accessibilityRole="header">{inv.invoiceRef}</Text>
                  <Text style={s.meta}>From {inv.organization.name} · for {inv.traveler.name}</Text>
                </View>
                <StatusBadge label={status.label} tone={status.tone} />
              </View>
              <Row label="Total" value={money(inv.totalCents)} />
              <Row label="Paid" value={money(inv.paidCents)} />
              <Row label="Still due" value={money(inv.dueCents)} />
              <Row label="Billed to" value={inv.issuedToName ?? '—'} />
              <Row label="Issued" value={showDay(inv.issuedAt) ?? '—'} />
              <Row label="Due date" value={showDay(inv.dueAt) ?? '—'} />
              {inv.bookingRef ? <Row label="Booking" value={inv.bookingRef} /> : null}
            </Card>

            <Card>
              <Text style={s.section}>What this invoice covers</Text>
              {inv.lineItems.map((line: any, i: number) => (
                <Row key={i} label={`${line.description}${line.quantity === null ? '' : ` × ${line.quantity}`}`} value={money(line.totalCents)} />
              ))}
              <Row label="Subtotal" value={money(inv.subtotalCents)} />
              <Row label="Tax" value={money(inv.taxCents)} />
              {inv.discountCents > 0 ? <Row label="Discount" value={`-${money(inv.discountCents)}`} /> : null}
            </Card>

            <Card>
              <Text style={s.section}>{inv.dueCents > 0 ? 'How to pay, or ask about it' : 'Questions about this invoice'}</Text>
              <Text style={s.meta}>
                {inv.dueCents > 0
                  ? `This screen only shows the invoice. Pay ${inv.issuer.name} directly, as agreed with them. Payments appear here once they record them.`
                  : `Contact ${inv.issuer.name} directly.`}
              </Text>
              {inv.issuer.phone ? <Contact label={`Call ${inv.issuer.phone}`} url={phoneLink(inv.issuer.phone)} /> : null}
              {inv.issuer.email ? <Contact label={`Email ${inv.issuer.email}`} url={`mailto:${inv.issuer.email}`} /> : null}
            </Card>
          </>
        ) : null}
    </ScrollView>
  );
}

function Contact({ label, url }: { label: string; url: string }) {
  return (
    <Pressable style={s.contact} accessibilityRole="link" onPress={() => void Linking.openURL(url).catch(() => undefined)}>
      <Text style={s.link}>{label}</Text>
    </Pressable>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <View style={s.row}>
      <Text style={s.label}>{label}</Text>
      <Text style={s.value}>{value}</Text>
    </View>
  );
}

const s = StyleSheet.create({
  head: { flexDirection: 'row', gap: spacing.md, alignItems: 'flex-start', marginBottom: spacing.sm },
  title: { fontSize: fontSize.lg, fontWeight: '700', color: colors.gray900 },
  section: { fontSize: fontSize.base, fontWeight: '700', color: colors.gray800, marginBottom: spacing.sm },
  meta: { fontSize: fontSize.xs, color: colors.gray500, marginTop: 2, lineHeight: 17 },
  row: { flexDirection: 'row', justifyContent: 'space-between', paddingVertical: 8, borderBottomWidth: 1, borderBottomColor: colors.gray100, gap: spacing.md },
  label: { fontSize: fontSize.sm, color: colors.gray500, flexShrink: 1 },
  value: { fontSize: fontSize.sm, color: colors.gray800, fontWeight: '600', flexShrink: 1, textAlign: 'right' },
  contact: { minHeight: 44, justifyContent: 'center' },
  link: { fontSize: fontSize.sm, color: colors.brand700, fontWeight: '600' },
});
