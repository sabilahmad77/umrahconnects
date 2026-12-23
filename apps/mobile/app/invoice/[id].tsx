import { useLocalSearchParams } from 'expo-router';
import { RefreshControl, ScrollView, StyleSheet, View } from 'react-native';
import { Card, Skeleton, StatusBadge } from '@/components/UI';
import { ErrorState, RequireModule, useRefresh } from '@/components/States';
import { PayOnWebsite } from '@/components/PayOnWebsite';
import { InvoiceActions } from '@/components/ops/InvoiceForms';
import { InvoiceTraveler } from '@/components/ops/InvoiceTraveler';
import { useInvoice } from '@/hooks/use-api';
import { useAuthStore } from '@/lib/auth-store';
import { hasCapability } from '@/lib/pure/access';
import { humanize } from '@/lib/pure/documents';
import { showDay } from '@/lib/pure/dates';
import { canPayInvoice, formatMoney, invoiceBalanceCents, invoiceStatus, lineTotalCents, webPages } from '@/lib/pure/payments';
import { colors, fontSize, page, radius, spacing } from '@/lib/theme';
import { INVOICE_STATUS_TONE, PAYMENT_STATUS_TONE } from '../(tabs)/finance';
import { Text } from '@/components/Type';

const date = (v?: string | null) => (v ? new Date(v).toLocaleDateString() : '—');

export default function InvoiceRoute() {
  return <RequireModule module="finance"><InvoiceDetail /></RequireModule>;
}

/**
 * One invoice exactly as the server reports it (GET /finance/invoices/:id). A card
 * payment or a refund is made on the website.
 */
function InvoiceDetail() {
  const { id: rawId } = useLocalSearchParams<{ id: string }>();
  const id = typeof rawId === 'string' ? rawId : undefined;
  const profile = useAuthStore((st) => st.profile);
  const invoice = useInvoice(id);
  const { refreshing, onRefresh } = useRefresh(invoice);
  const inv = invoice.data;
  const canCollect = hasCapability(profile, 'finance:payment:process');
  const balance = inv ? invoiceBalanceCents(inv) : null;
  const payments: any[] = Array.isArray(inv?.payments) ? inv.payments : [];
  const lines: any[] = Array.isArray(inv?.lineItems) ? inv.lineItems : [];

  return (
    <ScrollView
      keyboardShouldPersistTaps="handled"
      style={{ backgroundColor: colors.gray50 }}
      contentContainerStyle={{ ...page, padding: spacing.lg, gap: spacing.md, paddingBottom: spacing['3xl'] }}
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} />}
    >
      {invoice.isLoading ? <Skeleton h={180} style={{ borderRadius: radius.xl }} />
        : invoice.isError ? <ErrorState error={invoice.error} onRetry={() => void invoice.refetch()} />
        : inv && id ? (
          <>
            <Card>
              <View style={s.head}>
                <View style={{ flex: 1 }}>
                  <Text style={s.title}>{inv.invoiceRef ?? 'Invoice'}</Text>
                  <Text style={s.meta} numberOfLines={1}>{inv.issuedToName ?? '—'}</Text>
                </View>
                <StatusBadge label={humanize(invoiceStatus(inv))} tone={INVOICE_STATUS_TONE[invoiceStatus(inv)] ?? 'gray'} />
              </View>
              <Row label="Issued" value={showDay(inv.issuedAt) ?? '—'} />
              <Row label="Due" value={showDay(inv.dueAt) ?? '—'} />
              <Row label="Total" value={formatMoney(inv.totalCents, inv.currency)} />
              <Row label="Paid" value={formatMoney(inv.paidCents, inv.currency)} />
              <Row label="Outstanding" value={balance === null ? '—' : formatMoney(balance, inv.currency)} />
              {inv.notes ? <Text style={s.meta}>{inv.notes}</Text> : null}
              <InvoiceActions invoice={inv} />
            </Card>

            {canPayInvoice(inv) ? (
              <Card>
                {canCollect ? (
                  <PayOnWebsite url={(web) => webPages.invoice(web, id)} onReturn={invoice.refetch} label="Collect payment on the website" />
                ) : <Text style={s.meta}>Taking a card payment on this invoice needs the payment permission. Ask your finance team.</Text>}
              </Card>
            ) : inv.status === 'DRAFT' ? <Text style={s.meta}>This invoice is a draft. It takes payments once it is issued.</Text> : null}

            <InvoiceTraveler invoice={inv} />

            {lines.length > 0 ? (
              <Card>
                <Text style={s.section}>Items</Text>
                {lines.map((line, i) => (
                  <Row key={i} label={`${line.description ?? 'Item'}${line.qty ?? line.quantity ? ` × ${line.qty ?? line.quantity}` : ''}`} value={formatMoney(lineTotalCents(line), inv.currency)} />
                ))}
              </Card>
            ) : null}

            <Card>
              <Text style={s.section}>Payments ({payments.length})</Text>
              {payments.length === 0 ? <Text style={s.meta}>No payments recorded yet.</Text> : payments.map((p) => (
                <View key={p.id} style={s.payment}>
                  <View style={{ flex: 1 }}>
                    <Text style={s.value}>{formatMoney(p.amountCents, p.currency ?? inv.currency)}</Text>
                    <Text style={s.meta}>{humanize(p.gateway)}{p.paidAt ? ` · ${date(p.paidAt)}` : ''}</Text>
                  </View>
                  <StatusBadge label={humanize(p.status)} tone={PAYMENT_STATUS_TONE[p.status] ?? 'gray'} />
                </View>
              ))}
            </Card>
          </>
        ) : null}
    </ScrollView>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <View style={s.row}>
      <Text style={s.label} numberOfLines={2}>{label}</Text>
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
  value: { fontSize: fontSize.sm, color: colors.gray800, fontWeight: '600' },
  payment: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, paddingVertical: 8, borderTopWidth: 1, borderTopColor: colors.gray100 },
});
