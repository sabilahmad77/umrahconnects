import { useState } from 'react';
import { useRouter } from 'expo-router';
import { ActivityIndicator, Alert, FlatList, Modal, Pressable, RefreshControl, StyleSheet, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { CheckCircle2, Clock, FileText, Plus, X } from 'lucide-react-native';
import { Card, ScreenTitle, StatusBadge } from '@/components/UI';
import { ErrorState, ListState, RequireModule, useRefresh } from '@/components/States';
import { FilterChips, PagedFooter, SearchField, useDebounced } from '@/components/ListControls';
import { useApiGet, useCreateInvoice, usePagedList } from '@/hooks/use-api';
import { describeApiError } from '@/lib/api';
import { useAuthStore } from '@/lib/auth-store';
import { canOpen, hasCapability } from '@/lib/pure/access';
import { humanize, isIsoDate } from '@/lib/pure/documents';
import { countLabel } from '@/lib/pure/lists';
import { showDay } from '@/lib/pure/dates';
import { draftInvoiceBody, formatMoney, invoiceStatus, otherCurrencyLines, toCents } from '@/lib/pure/payments';
import { testId } from '@/lib/pure/test-id';
import { colors, fontSize, page, radius, spacing } from '@/lib/theme';
import { FormScroll, SheetBody } from '@/components/Keyboard';
import { Text, TextInput } from '@/components/Type';

export const INVOICE_STATUS_TONE: Record<string, any> = {
  DRAFT: 'gray', ISSUED: 'blue', SENT: 'blue', PARTIALLY_PAID: 'yellow', PAID: 'green', OVERDUE: 'red', CANCELLED: 'gray', VOID: 'gray',
};
export const PAYMENT_STATUS_TONE: Record<string, any> = {
  PENDING: 'yellow', PROCESSING: 'blue', AUTHORIZED: 'blue', COMPLETED: 'green', FAILED: 'red', REFUNDED: 'gray', PARTIALLY_REFUNDED: 'gray', DISPUTED: 'red',
};

const INVOICE_STATUSES = ['DRAFT', 'ISSUED', 'SENT', 'PARTIALLY_PAID', 'PAID', 'OVERDUE', 'CANCELLED', 'VOID'];

export default function FinanceRoute() {
  return <RequireModule module="finance"><FinanceScreen /></RequireModule>;
}

/**
 * Invoices and payments exactly as the server reports them (read-only status).
 * "Paid" appears only when the invoice or payment status from the API says so.
 */
function FinanceScreen() {
  const profile = useAuthStore((st) => st.profile);
  const canStats = hasCapability(profile, 'finance:report:read');
  const canPayments = canOpen(profile, 'payments');
  const canCreate = hasCapability(profile, 'finance:invoice:create');
  const [tab, setTab] = useState<'invoices' | 'payments'>('invoices');
  const stats = useApiGet('/finance/stats', undefined, canStats);
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState<string | null>(null);
  const query = useDebounced(search.trim());
  const list = usePagedList(['finance', 'invoices'], '/finance/invoices', { search: query || undefined, status: status ?? undefined });
  const payments = usePagedList(['finance', 'payments'], '/finance/payments', {}, { enabled: canPayments && tab === 'payments' });
  const { refreshing, onRefresh } = useRefresh(list, ...(canStats ? [stats] : []), ...(canPayments && tab === 'payments' ? [payments] : []));
  const [open, setOpen] = useState(false);
  const active = tab === 'invoices' ? list : payments;
  const items: any[] = active.items;

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: colors.gray50 }} edges={['top']}>
      <FlatList
        contentContainerStyle={{ ...page, padding: spacing.lg, paddingBottom: spacing['3xl'] }}
        data={items}
        keyExtractor={(it) => it.id}
        keyboardShouldPersistTaps="handled"
        ListHeaderComponent={
          <View style={{ gap: spacing.md, marginBottom: spacing.md }}>
            <ScreenTitle title="Finance" subtitle="Invoices and payments" />

            {canStats ? (
              stats.isError ? <ErrorState error={stats.error} onRetry={() => void stats.refetch()} compact /> : (
                <>
                  <View style={s.heroCard}>
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm }}>
                      <CheckCircle2 color={colors.white} size={18} />
                      <Text style={s.heroLabel}>Collected on invoices</Text>
                    </View>
                    <Text style={s.heroValue} numberOfLines={1} adjustsFontSizeToFit>{stats.isLoading ? '…' : formatMoney(stats.data?.paid?.amountCents, stats.data?.currency)}</Text>
                    <Text style={s.heroSub}>{countLabel(stats.data?.paid?.count, 'invoice')} paid in full</Text>
                  </View>
                  <View style={{ flexDirection: 'row', gap: spacing.md }}>
                    <Card style={{ flex: 1 }}>
                      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                        <Clock color={colors.yellow600} size={16} />
                        <Text style={s.statLabel}>Outstanding</Text>
                      </View>
                      <Text style={s.statValue}>{formatMoney(stats.data?.outstanding?.amountCents, stats.data?.currency)}</Text>
                      <Text style={s.statSub}>{countLabel(stats.data?.outstanding?.count, 'invoice')}</Text>
                    </Card>
                    <Card style={{ flex: 1 }}>
                      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                        <FileText color={colors.gray500} size={16} />
                        <Text style={s.statLabel}>Draft</Text>
                      </View>
                      <Text style={s.statValue}>{formatMoney(stats.data?.draft?.amountCents, stats.data?.currency)}</Text>
                      <Text style={s.statSub}>{countLabel(stats.data?.draft?.count, 'draft')}</Text>
                    </Card>
                  </View>
                  {otherCurrencyLines(stats.data?.otherCurrencies).map((line) => <Text key={line} style={s.statSub}>Also {line}</Text>)}
                </>
              )
            ) : null}

            {canPayments ? (
              <View style={s.segment}>
                {(['invoices', 'payments'] as const).map((k) => (
                  <Pressable key={k} testID={testId('tab', k)} onPress={() => setTab(k)} style={[s.segBtn, tab === k && s.segBtnActive]} accessibilityRole="tab" accessibilityState={{ selected: tab === k }}>
                    <Text style={[s.segText, tab === k && s.segTextActive]}>{k === 'invoices' ? 'Invoices' : 'Payments'}</Text>
                  </Pressable>
                ))}
              </View>
            ) : null}
            {tab === 'invoices' ? (
              <>
                <SearchField value={search} onChangeText={setSearch} placeholder="Search reference or client…" />
                <FilterChips options={INVOICE_STATUSES} value={status} onChange={setStatus} />
              </>
            ) : null}
          </View>
        }
        ItemSeparatorComponent={() => <View style={{ height: spacing.sm }} />}
        renderItem={({ item }) => tab === 'invoices' ? <InvoiceRow item={item} /> : <PaymentRow item={item} />}
        ListEmptyComponent={
          <ListState query={active} skeletonHeight={90} skeletons={4}
            empty={{ icon: <FileText color={colors.gray300} size={40} />, title: tab === 'payments' ? 'No payments recorded' : query || status ? 'No matching invoices' : 'No invoices yet' }} />
        }
        ListFooterComponent={
          <PagedFooter loaded={items.length} total={active.total} hasMore={!!active.hasNextPage} loading={active.isFetchingNextPage} failed={active.isFetchNextPageError} onMore={() => void active.fetchNextPage()} />
        }
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} />}
      />

      {canCreate && tab === 'invoices' ? (
        <Pressable testID="add" style={s.fab} onPress={() => setOpen(true)} accessibilityRole="button" accessibilityLabel="New draft invoice">
          <Plus color={colors.white} size={24} />
        </Pressable>
      ) : null}

      {open && <AddInvoiceModal onClose={() => setOpen(false)} />}
    </SafeAreaView>
  );
}

function InvoiceRow({ item }: { item: any }) {
  const router = useRouter();
  const status = invoiceStatus(item);
  const isOverdue = status === 'OVERDUE';
  return (
    <Pressable onPress={() => router.push({ pathname: '/invoice/[id]', params: { id: item.id } } as any)} accessibilityRole="button">
    <Card>
      <View style={s.invHead}>
        <View style={[s.invIcon, { backgroundColor: isOverdue ? colors.red50 : colors.brand50 }]}>
          <FileText color={isOverdue ? colors.red600 : colors.brand600} size={18} />
        </View>
        <View style={{ flex: 1 }}>
          <Text style={s.invRef}>{item.invoiceRef ?? item.id?.slice(0, 8)}</Text>
          <Text style={s.invMeta} numberOfLines={1}>{item.type === 'VENDOR' ? 'Supplier invoice · ' : item.type === 'CREDIT_NOTE' ? 'Credit note · ' : ''}{item.issuedToName ?? '—'}</Text>
        </View>
        <StatusBadge label={status.replace(/_/g, ' ') || '—'} tone={INVOICE_STATUS_TONE[status] ?? 'gray'} />
      </View>
      <View style={s.invFoot}>
        <View>
          <Text style={[s.invAmount, isOverdue && { color: colors.red600 }]}>{formatMoney(item.totalCents, item.currency)}</Text>
          <Text style={s.invDate}>Paid {formatMoney(item.paidCents, item.currency)}</Text>
        </View>
        <Text style={s.invDate}>Due {showDay(item.dueAt) ?? '—'}</Text>
      </View>
    </Card>
    </Pressable>
  );
}

function PaymentRow({ item }: { item: any }) {
  return (
    <Card>
      <View style={s.invHead}>
        <View style={{ flex: 1 }}>
          <Text style={s.invRef}>{formatMoney(item.amountCents, item.currency)}</Text>
          <Text style={s.invMeta}>{item.gateway ? humanize(item.gateway) : '—'}{item.gatewayRef ? ` · ${item.gatewayRef}` : ''}</Text>
        </View>
        <StatusBadge label={item.status?.replace(/_/g, ' ') ?? '—'} tone={PAYMENT_STATUS_TONE[item.status] ?? 'gray'} />
      </View>
      <View style={s.invFoot}>
        <Text style={s.invDate}>{item.paidAt ? `Paid ${new Date(item.paidAt).toLocaleDateString()}` : item.failureReason ?? 'Not completed'}</Text>
        {item.refundedCents ? <Text style={s.invDate}>Refunded {formatMoney(item.refundedCents, item.currency)}</Text> : null}
      </View>
    </Card>
  );
}

function AddInvoiceModal({ onClose }: { onClose: () => void }) {
  const [clientName, setClientName] = useState('');
  const [description, setDescription] = useState('Service rendered');
  const [amount, setAmount] = useState('');
  const [dueDate, setDueDate] = useState('');
  const createM = useCreateInvoice();

  const submit = async () => {
    if (!clientName.trim() || !amount.trim()) {
      return Alert.alert('Required', 'Client name and amount required.');
    }
    const unitPriceCents = toCents(amount);
    if (!unitPriceCents) return Alert.alert('Check the amount', 'Enter an amount greater than zero, with at most two decimals.');
    if (dueDate && !isIsoDate(dueDate)) return Alert.alert('Check the date', 'Use the format YYYY-MM-DD for the due date.');
    try {
      await createM.mutateAsync({
        ...draftInvoiceBody(clientName, description, unitPriceCents),
        dueDate: dueDate || undefined,
      });
      onClose();
      Alert.alert('Draft invoice saved', 'It stays a draft until it is issued. Open it to issue it.');
    } catch (e) {
      Alert.alert('Could not create invoice', describeApiError(e).message);
    }
  };

  return (
    <Modal visible animationType="slide" presentationStyle="formSheet" onRequestClose={() => { if (!createM.isPending) onClose(); }}>
      <SheetBody>
        <View style={s.modalHeader}>
          <Pressable testID="sheet-close" onPress={onClose} disabled={createM.isPending} accessibilityRole="button" accessibilityLabel="Close" hitSlop={8}><X size={24} color={colors.gray600} /></Pressable>
          <Text style={s.modalTitle}>New invoice</Text>
          <Pressable testID="sheet-submit" onPress={submit} disabled={createM.isPending} accessibilityRole="button" accessibilityLabel="Save invoice" accessibilityState={{ disabled: createM.isPending, busy: createM.isPending }}>
            {createM.isPending ? <ActivityIndicator color={colors.brand600} /> : <Text style={s.postBtn}>Save</Text>}
          </Pressable>
        </View>
        <FormScroll contentContainerStyle={{ ...page, padding: spacing.lg, gap: spacing.md }}>
          <View>
            <Text style={s.fLabel}>Client name *</Text>
            <TextInput testID="field-client-name" accessibilityLabel="Client name" value={clientName} onChangeText={setClientName} placeholder="Al-Haramain Tours" placeholderTextColor={colors.gray400} style={s.input} />
          </View>
          <View>
            <Text style={s.fLabel}>Description</Text>
            <TextInput testID="field-description" accessibilityLabel="Description" value={description} onChangeText={setDescription} placeholder="Service rendered" placeholderTextColor={colors.gray400} style={s.input} />
          </View>
          <View style={{ flexDirection: 'row', gap: spacing.sm }}>
            <View style={{ flex: 1 }}>
              <Text style={s.fLabel}>Amount (SAR) *</Text>
              <TextInput testID="field-amount" accessibilityLabel="Amount" value={amount} onChangeText={setAmount} keyboardType="decimal-pad" style={s.input} />
            </View>
            <View style={{ flex: 1 }}>
              <Text style={s.fLabel}>Due date (YYYY-MM-DD)</Text>
              <TextInput testID="field-due-date" accessibilityLabel="Due date, year-month-day" value={dueDate} keyboardType="numbers-and-punctuation" onChangeText={setDueDate} placeholder="2026-08-01" placeholderTextColor={colors.gray400} style={s.input} />
            </View>
          </View>
        </FormScroll>
      </SheetBody>
    </Modal>
  );
}

const s = StyleSheet.create({
  heroCard: {
    backgroundColor: colors.brand500,
    borderRadius: radius['2xl'],
    padding: spacing.xl,
    gap: 6,
  },
  heroLabel: { color: colors.white, fontSize: fontSize.sm, fontWeight: '600', opacity: 0.9 },
  heroValue: { color: colors.white, fontSize: fontSize['3xl'], fontWeight: '700', marginTop: 4 },
  heroSub: { color: colors.white, fontSize: fontSize.xs, opacity: 0.8 },
  statLabel: { fontSize: fontSize.xs, color: colors.gray600, fontWeight: '600' },
  statValue: { fontSize: fontSize.xl, fontWeight: '700', color: colors.gray900, marginTop: 6 },
  statSub: { fontSize: 11, color: colors.gray400, marginTop: 2 },
  invHead: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  invIcon: { width: 36, height: 36, borderRadius: radius.lg, alignItems: 'center', justifyContent: 'center' },
  invRef: { fontSize: fontSize.base, fontWeight: '700', color: colors.gray900 },
  invMeta: { fontSize: fontSize.xs, color: colors.gray500, marginTop: 2 },
  invFoot: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginTop: spacing.md, paddingTop: spacing.sm, borderTopWidth: 1, borderTopColor: colors.gray100 },
  invAmount: { fontSize: fontSize.lg, fontWeight: '700', color: colors.gray800 },
  invDate: { fontSize: fontSize.xs, color: colors.gray500 },
  segment: { flexDirection: 'row', backgroundColor: colors.gray100, borderRadius: radius.lg, padding: 3 },
  segBtn: { flex: 1, paddingVertical: 8, borderRadius: radius.md, alignItems: 'center' },
  segBtnActive: { backgroundColor: colors.white },
  segText: { fontSize: fontSize.sm, color: colors.gray500, fontWeight: '600' },
  segTextActive: { color: colors.brand600 },

  fab: {
    position: 'absolute', bottom: 100, right: 24,
    width: 56, height: 56, borderRadius: 28,
    backgroundColor: colors.brand500, alignItems: 'center', justifyContent: 'center',
    shadowColor: colors.brand500, shadowOpacity: 0.4, shadowRadius: 12, shadowOffset: { width: 0, height: 6 }, elevation: 8,
  },
  modalHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', padding: spacing.md, borderBottomWidth: 1, borderBottomColor: colors.gray100, backgroundColor: colors.white },
  modalTitle: { fontSize: fontSize.base, fontWeight: '700', color: colors.gray900 },
  postBtn: { color: colors.brand600, fontWeight: '700', fontSize: fontSize.base },
  fLabel: { fontSize: 11, fontWeight: '700', color: colors.gray600, textTransform: 'uppercase', letterSpacing: 0.5, marginBottom: 6 },
  input: {
    backgroundColor: colors.white, borderRadius: radius.lg, borderWidth: 1, borderColor: colors.gray200,
    paddingHorizontal: spacing.md, paddingVertical: 12, fontSize: fontSize.sm, color: colors.gray900,
  },
});
