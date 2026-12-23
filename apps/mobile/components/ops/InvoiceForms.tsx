import { useRef, useState } from 'react';
import { Alert, StyleSheet, View } from 'react-native';
import { useRouter } from 'expo-router';
import { alertFailure, confirmAction, SmallButton } from '@/components/Actions';
import { EditNotice } from '@/components/EditNotice';
import { ChipPicker, Field, FormSheet } from '@/components/Forms';
import { Text } from '@/components/Type';
import { useApiAction } from '@/hooks/use-api';
import { useEditForm } from '@/hooks/use-edit-form';
import { describeApiError } from '@/lib/api';
import { useAuthStore } from '@/lib/auth-store';
import { hasCapability } from '@/lib/pure/access';
import { dayField, momentFields } from '@/lib/pure/dates';
import { centsField, invoiceEditable, invoiceEditBody, type InvoiceDraft, type InvoiceMove, invoiceMovePath, invoiceMoves, paymentBody, PAYMENT_METHODS } from '@/lib/pure/operations';
import { canPayInvoice, formatMoney, outstandingCents } from '@/lib/pure/payments';
import { colors, fontSize, spacing } from '@/lib/theme';

const MOVE_LABEL: Record<InvoiceMove, string> = { ISSUED: 'Issue invoice', SENT: 'Mark as sent', OVERDUE: 'Mark overdue', VOID: 'Void invoice' };
const MOVE_WARNING: Partial<Record<InvoiceMove, string>> = {
  ISSUED: 'The amounts are fixed once an invoice is issued.',
  SENT: 'Send it to the customer yourself; the system does not email it.',
  VOID: 'A void invoice takes no payments and cannot be reopened. Refund any money already received separately.',
};

/** What this account may do to an invoice. Refunds and card payments stay on the website. */
export function InvoiceActions({ invoice: inv }: { invoice: any }) {
  const profile = useAuthStore((st) => st.profile);
  const router = useRouter();
  const canEdit = hasCapability(profile, 'finance:invoice:create');
  const canApprove = hasCapability(profile, 'finance:invoice:approve');
  const canRecord = hasCapability(profile, 'finance:payment:process') && canPayInvoice(inv);
  const act = useApiAction('finance', 'bookings', 'reports');
  const [form, setForm] = useState<'edit' | 'payment' | null>(null);
  const moves = canApprove ? invoiceMoves(inv.status) : [];
  const go = (to: InvoiceMove) => {
    const run = () => act.mutate({ method: 'put', ...invoiceMovePath(inv.id, to) }, { onError: alertFailure('The invoice was not updated') });
    const warning = MOVE_WARNING[to];
    if (warning) confirmAction(`${MOVE_LABEL[to]}?`, warning, MOVE_LABEL[to], run); else run();
  };
  const cancelDraft = () => confirmAction('Cancel this draft?', 'It leaves the list of open invoices. It was never issued to the customer.', 'Cancel draft', () =>
    act.mutate({ method: 'delete', path: `/finance/invoices/${inv.id}` }, { onSuccess: () => { if (router.canGoBack()) router.back(); }, onError: alertFailure('The draft was not cancelled') }));
  if (!moves.length && !canRecord && !(canEdit && invoiceEditable(inv.status))) return null;
  return (
    <View style={s.actions}>
      {canRecord ? <SmallButton title="Record payment" onPress={() => setForm('payment')} /> : null}
      {moves.map((to) => <SmallButton key={to} title={MOVE_LABEL[to]} tone={to === 'VOID' ? 'danger' : to === 'ISSUED' ? 'primary' : 'quiet'} disabled={act.isPending} onPress={() => go(to)} />)}
      {canEdit && invoiceEditable(inv.status) ? <SmallButton title="Edit" tone="quiet" onPress={() => setForm('edit')} /> : null}
      {canEdit && inv.status === 'DRAFT' ? <SmallButton title="Cancel draft" tone="danger" disabled={act.isPending} onPress={cancelDraft} /> : null}
      {form === 'edit' ? <EditInvoiceForm invoice={inv} onClose={() => setForm(null)} /> : null}
      {form === 'payment' ? <RecordPaymentForm invoice={inv} onClose={() => setForm(null)} /> : null}
    </View>
  );
}

const INVOICE_LABELS = { name: 'Customer name', email: 'Customer email', due: 'Due date' };
const invoiceDraft = (inv: any): InvoiceDraft => ({
  name: inv.issuedToName ?? '', email: inv.issuedToEmail ?? '', subtotal: centsField(inv.subtotalCents), tax: centsField(inv.taxCents), due: dayField(inv.dueAt), notes: inv.notes ?? '',
});

function EditInvoiceForm({ invoice: opened, onClose }: { invoice: any; onClose: () => void }) {
  const { d, setD, item: inv, version, error, setError, fail, notice } = useEditForm(opened, invoiceDraft, `/finance/invoices/${opened.id}`);
  const draft = inv.status === 'DRAFT';
  const save = useApiAction('finance', 'bookings');
  const field = (key: keyof InvoiceDraft) => ({ value: d[key], onChangeText: (value: string) => setD((x) => ({ ...x, [key]: value })) });
  const submit = () => {
    const result = invoiceEditBody(d, draft, inv);
    if ('problem' in result) return setError(result.problem);
    setError(null);
    save.mutate({ method: 'put', path: `/finance/invoices/${inv.id}`, body: { ...result.body, rowVersion: version } }, { onSuccess: onClose, onError: (e) => fail(e) });
  };
  return (
    <FormSheet title="Edit invoice" cta="Save" busy={save.isPending} error={error} notice={<EditNotice notice={notice} noun="invoice" labels={INVOICE_LABELS} />} onClose={onClose} onSubmit={submit}>
      <Field label="Customer name" {...field('name')} maxLength={200} />
      <Field label="Customer email" {...field('email')} keyboardType="email-address" autoCapitalize="none" maxLength={255} />
      {draft ? (
        <>
          <Field label={`Subtotal in ${inv.currency ?? 'SAR'}`} {...field('subtotal')} keyboardType="decimal-pad" />
          <Field label={`Tax in ${inv.currency ?? 'SAR'}`} {...field('tax')} keyboardType="decimal-pad" />
        </>
      ) : <Text style={s.hint}>Amounts are fixed once an invoice is issued. To change them, void it and create a new one.</Text>}
      <Field label="Due date (YYYY-MM-DD)" {...field('due')} keyboardType="numbers-and-punctuation" />
      <Field label="Notes" {...field('notes')} multiline maxLength={5000} />
    </FormSheet>
  );
}

function RecordPaymentForm({ invoice: inv, onClose }: { invoice: any; onClose: () => void }) {
  const owed = outstandingCents(inv.totalCents, inv.paidCents) ?? 0;
  const today = momentFields(new Date().toISOString()).day;
  const [d, setD] = useState({ amount: centsField(owed), method: 'bank_transfer', reference: '', paidOn: today });
  const [error, setError] = useState<string | null>(null);
  // One key per form: pressing twice, or again after a lost answer, records the payment once.
  const key = useRef(`mobile-${inv.id}-${Date.now()}-${Math.random().toString(36).slice(2)}`);
  const record = useApiAction<any>('finance', 'bookings', 'reports');
  const set = (k: keyof typeof d) => (value: string) => setD((x) => ({ ...x, [k]: value }));
  const submit = () => {
    const result = paymentBody(d, owed, today);
    if ('problem' in result) return setError(result.problem);
    setError(null);
    record.mutate({ path: `/finance/invoices/${inv.id}/payments`, body: { ...result.body, idempotencyKey: key.current } }, {
      onSuccess: (saved) => { onClose(); if (saved?.idempotentReplay) Alert.alert('Already recorded', `Your earlier try had recorded ${formatMoney(saved.amountCents, saved.currency)} already, so nothing was added.`); },
      onError: (e) => setError(describeApiError(e).message),
    });
  };
  return (
    <FormSheet title="Record payment" cta="Record" busy={record.isPending} error={error} onClose={onClose} onSubmit={submit}>
      <Text style={s.hint}>For money received outside the system. {formatMoney(owed, inv.currency)} is outstanding.</Text>
      <Field label={`Amount in ${inv.currency ?? 'SAR'}`} value={d.amount} onChangeText={set('amount')} keyboardType="decimal-pad" />
      <ChipPicker label="Method" options={Object.keys(PAYMENT_METHODS)} value={d.method} onChange={set('method')} format={(m) => PAYMENT_METHODS[m]} />
      <Field label="Received on (YYYY-MM-DD)" value={d.paidOn} onChangeText={set('paidOn')} keyboardType="numbers-and-punctuation" />
      <Field label="Reference" value={d.reference} onChangeText={set('reference')} maxLength={200} />
    </FormSheet>
  );
}

const s = StyleSheet.create({
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm, marginTop: spacing.md },
  hint: { fontSize: fontSize.xs, color: colors.gray500, lineHeight: 17 },
});
