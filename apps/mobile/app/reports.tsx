import { ReactNode } from 'react';
import { RefreshControl, ScrollView, StyleSheet, View } from 'react-native';
import { BookOpen, DollarSign, FileCheck2, TrendingUp, Users } from 'lucide-react-native';
import { Card, KpiCard, Skeleton } from '@/components/UI';
import { useApiGet } from '@/hooks/use-api';
import { ErrorState, num, RequireModule, useRefresh } from '@/components/States';
import { useAuthStore } from '@/lib/auth-store';
import { hasCapability } from '@/lib/pure/access';
import { formatMoney, otherCurrencyLines } from '@/lib/pure/payments';
import { colors, fontSize, page, radius, spacing } from '@/lib/theme';
import { Text } from '@/components/Type';

export default function ReportsRoute() {
  return <RequireModule module="reports"><ReportsScreen /></RequireModule>;
}

function ReportsScreen() {
  const canFinance = hasCapability(useAuthStore((st) => st.profile), 'finance:report:read');
  const overview = useApiGet('/reports/overview');
  const pilgrims = useApiGet('/reports/pilgrims');
  const bookings = useApiGet('/reports/bookings');
  const visa = useApiGet('/reports/visa');
  // Only /reports/finance needs finance:report:read; the other reports are open on reporting:report:read.
  const finance = useApiGet('/reports/finance', undefined, canFinance);
  const { refreshing, onRefresh } = useRefresh(overview, pilgrims, bookings, visa, ...(canFinance ? [finance] : []));
  const section = (q: { isLoading: boolean; isError: boolean; error: unknown; refetch: () => Promise<unknown> }, body: () => ReactNode) =>
    q.isLoading ? <Skeleton h={120} /> : q.isError ? <ErrorState error={q.error} onRetry={() => void q.refetch()} compact /> : body();

  const renderBars = (data: Record<string, number> | undefined, palette: string[]) => {
    if (!data) return null;
    const entries = Object.entries(data);
    if (entries.every(([, v]) => !Number(v))) return <Text style={s.none}>No records yet</Text>;
    const max = Math.max(...entries.map(([, v]) => Number(v)), 1);
    return (
      <View style={{ gap: 10 }}>
        {entries.map(([label, value], i) => (
          <View key={label}>
            <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
              <Text style={s.barLabel}>{label.replace(/_/g, ' ')}</Text>
              <Text style={s.barValue}>{String(value)}</Text>
            </View>
            <View style={s.barTrack}>
              <View style={[s.barFill, { width: `${(Number(value) / max) * 100}%`, backgroundColor: palette[i % palette.length] }]} />
            </View>
          </View>
        ))}
      </View>
    );
  };

  return (
    <ScrollView
      keyboardShouldPersistTaps="handled"
      style={{ backgroundColor: colors.gray50 }}
      contentContainerStyle={{ ...page, padding: spacing.lg, gap: spacing.md, paddingBottom: spacing['3xl'] }}
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} />}
    >
      {/* KPI grid */}
      <View style={s.kpiGrid}>
        {overview.isError ? <View style={{ width: '100%' }}><ErrorState error={overview.error} onRetry={() => void overview.refetch()} compact /></View> : overview.isLoading ? (
          [0,1,2,3].map(i => <View key={i} style={s.kpiCell}><Skeleton h={120} style={{ borderRadius: radius.xl }} /></View>)
        ) : (
          <>
            <View style={s.kpiCell}><KpiCard label="Total Pilgrims" value={num(overview.data?.totalPilgrims)} icon={<Users />} tint="blue" /></View>
            <View style={s.kpiCell}><KpiCard label="Confirmed" value={num(overview.data?.confirmedBookings)} icon={<BookOpen />} tint="green" /></View>
            {overview.data?.financeIncluded ? <View style={s.kpiCell}><KpiCard label="Revenue collected" value={formatMoney(overview.data?.revenuePaidCents, overview.data?.currency)} icon={<DollarSign />} tint="brand" /></View> : null}
            <View style={s.kpiCell}>
              <KpiCard
                label="Visa Approval"
                value={visa.data?.successRate != null ? `${Number(visa.data.successRate).toFixed(1)}%` : '—'}
                icon={<FileCheck2 />}
                tint="purple"
              />
            </View>
          </>
        )}
      </View>

      <Card>
        <View style={s.titleRow}>
          <Users color={colors.blue600} size={18} />
          <Text style={s.title}>Pilgrim status</Text>
        </View>
        {section(pilgrims, () => renderBars(pilgrims.data?.byStatus, [colors.brand500, colors.green500, colors.blue500, colors.purple500, colors.yellow500, colors.red500]))}
      </Card>

      <Card>
        <View style={s.titleRow}>
          <BookOpen color={colors.green600} size={18} />
          <Text style={s.title}>Bookings by status</Text>
        </View>
        {section(bookings, () => renderBars(bookings.data?.byStatus, [colors.green500, colors.brand500, colors.purple500, colors.blue500, colors.yellow500, colors.red500]))}
      </Card>

      <Card>
        <View style={s.titleRow}>
          <FileCheck2 color={colors.yellow600} size={18} />
          <Text style={s.title}>Visa pipeline</Text>
        </View>
        {section(visa, () => renderBars(visa.data?.byStatus, [colors.yellow500, colors.green500, colors.brand500, colors.blue500, colors.red500, colors.purple500]))}
      </Card>

      {canFinance ? <Card>
        <View style={s.titleRow}>
          <DollarSign color={colors.brand600} size={18} />
          <Text style={s.title}>Invoices</Text>
        </View>
        {section(finance, () => (
          <View style={{ gap: spacing.sm }}>
            {[
              { label: 'Collected',   cents: finance.data?.collectedCents,           color: colors.brand500 },
              { label: 'Outstanding', cents: finance.data?.outstanding?.amountCents, color: colors.yellow500 },
              { label: 'Draft',       cents: finance.data?.draft?.amountCents,       color: colors.gray400 },
            ].map((b) => (
              <View key={b.label} style={s.financeRow}>
                <View style={{ flex: 1 }}>
                  <Text style={s.barLabel}>{b.label}</Text>
                </View>
                <Text style={[s.barValue, { color: b.color, fontWeight: '700' }]}>{formatMoney(b.cents, finance.data?.currency)}</Text>
              </View>
            ))}
            {otherCurrencyLines(finance.data?.otherCurrencies).map((line) => <Text key={line} style={s.barLabel}>Also {line}</Text>)}
          </View>
        ))}
      </Card> : null}

      <Card>
        <View style={s.titleRow}>
          <TrendingUp color={colors.red600} size={18} />
          <Text style={s.title}>Monthly booking trend (Saudi time)</Text>
        </View>
        {section(bookings, () => (
          <View style={{ gap: spacing.xs }}>
            {(bookings.data?.monthlyTrend ?? []).slice(-6).map((t: any, _i: number, arr: any[]) => { const trendMax = Math.max(1, ...arr.map((x: any) => Number(x.count) || 0)); return (
              <View key={t.month} style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm }}>
                <Text style={[s.barLabel, { width: 70 }]}>{t.month}</Text>
                <View style={[s.barTrack, { flex: 1 }]}>
                  <View style={[s.barFill, { width: `${(Number(t.count) / trendMax) * 100}%`, backgroundColor: colors.brand500 }]} />
                </View>
                <Text style={s.barValue}>{t.count}</Text>
              </View>
            ); })}
            {(!bookings.data?.monthlyTrend || bookings.data.monthlyTrend.length === 0) && (
              <Text style={{ color: colors.gray400, fontSize: fontSize.xs, textAlign: 'center', padding: spacing.md }}>No trend data</Text>
            )}
          </View>
        ))}
      </Card>
    </ScrollView>
  );
}

const s = StyleSheet.create({
  none: { fontSize: fontSize.xs, color: colors.gray400, textAlign: 'center', padding: spacing.md },
  kpiGrid: { flexDirection: 'row', flexWrap: 'wrap', marginHorizontal: -spacing.sm / 2 },
  kpiCell: { width: '50%', paddingHorizontal: spacing.sm / 2, marginBottom: spacing.md },
  titleRow: { flexDirection: 'row', alignItems: 'center', gap: 6, marginBottom: spacing.md },
  title: { fontSize: fontSize.base, fontWeight: '700', color: colors.gray900 },
  barLabel: { fontSize: fontSize.xs, color: colors.gray600, fontWeight: '500' },
  barValue: { fontSize: fontSize.xs, color: colors.gray800, fontWeight: '600' },
  barTrack: { height: 8, backgroundColor: colors.gray100, borderRadius: 999, marginTop: 4, overflow: 'hidden' },
  barFill: { height: '100%', borderRadius: 999 },
  financeRow: { flexDirection: 'row', alignItems: 'center', paddingVertical: 6 },
});
