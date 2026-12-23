import { Pressable, StyleSheet, View } from 'react-native';
import { useRouter } from 'expo-router';
import { PagedFooter } from '@/components/ListControls';
import { ErrorState } from '@/components/States';
import { Text } from '@/components/Type';
import { Card, Skeleton, StatusBadge } from '@/components/UI';
import type { useMyInvoices } from '@/hooks/use-api';
import { showDay } from '@/lib/pure/dates';
import { formatMoney, travelerInvoiceStatus } from '@/lib/pure/payments';
import { colors, fontSize, radius, spacing } from '@/lib/theme';

/** Invoices organizations issued to the signed-in traveler, under their trips. Read only. */
export function MyInvoices({ list }: { list: ReturnType<typeof useMyInvoices> }) {
  const router = useRouter();
  return (
    <Card>
      <Text style={s.title} accessibilityRole="header">Invoices</Text>
      {list.isLoading ? <Skeleton h={72} style={{ borderRadius: radius.lg }} />
        : list.isError && list.items.length === 0 ? <ErrorState compact error={list.error} onRetry={() => void list.refetch()} />
        : list.items.length === 0 ? <Text style={s.meta}>No invoice has been issued to you yet. Once a linked travel organizer issues one to you, it appears here.</Text>
        : list.items.map((inv: any) => {
          const status = travelerInvoiceStatus(inv);
          return (
            <Pressable key={inv.id} testID="my-invoice-row" style={s.item} accessibilityRole="button" onPress={() => router.push(`/my-invoice/${inv.id}` as any)}>
              <View style={{ flex: 1 }}>
                <Text style={s.value}>{inv.invoiceRef}</Text>
                <Text style={s.meta}>{inv.organization?.name ?? 'Organization'} · for {inv.traveler?.name ?? 'you'}</Text>
                <Text style={s.meta}>Total {formatMoney(inv.totalCents, inv.currency)} · Paid {formatMoney(inv.paidCents, inv.currency)}</Text>
                <Text style={s.due}>{inv.dueCents > 0 ? `${formatMoney(inv.dueCents, inv.currency)} due${inv.dueAt ? ` by ${showDay(inv.dueAt)}` : ''}` : 'Nothing due'}</Text>
              </View>
              <StatusBadge label={status.label} tone={status.tone} />
            </Pressable>
          );
        })}
      <PagedFooter loaded={list.items.length} total={list.total} hasMore={!!list.hasNextPage} loading={list.isFetchingNextPage} failed={list.isFetchNextPageError} onMore={() => void list.fetchNextPage()} />
    </Card>
  );
}

const s = StyleSheet.create({
  title: { fontSize: fontSize.lg, fontWeight: '700', color: colors.gray900, marginBottom: spacing.xs },
  meta: { fontSize: fontSize.xs, color: colors.gray500, marginTop: 2, lineHeight: 17 },
  value: { fontSize: fontSize.sm, color: colors.gray800, fontWeight: '600' },
  due: { fontSize: fontSize.sm, color: colors.gray900, fontWeight: '700', marginTop: 4 },
  item: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, paddingVertical: 10, borderTopWidth: 1, borderTopColor: colors.gray100 },
});
