import { useRouter } from 'expo-router';
import { ReactNode } from 'react';
import { RefreshControl, ScrollView, StyleSheet, TouchableOpacity, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import {
  BookOpen, Building2, Bus, DollarSign, FileCheck2, Globe, Inbox, Newspaper, ShoppingBag, TrendingUp, Users, UsersRound, Wallet,
} from 'lucide-react-native';
import { Card, KpiCard, ScreenTitle, SectionTitle, Skeleton } from '@/components/UI';
import { ErrorState, num, useRefresh } from '@/components/States';
import { useApiGet } from '@/hooks/use-api';
import { useAuthStore } from '@/lib/auth-store';
import { canOpen, DASHBOARD_LABEL, displayName, hasCapability, isPendingOrganization, type ModuleKey } from '@/lib/pure/access';
import { formatMoney, otherCurrencyLines } from '@/lib/pure/payments';
import { colors, fontSize, page, radius, spacing } from '@/lib/theme';
import SocialScreen from '../social';
import { Text } from '@/components/Type';

type Tint = 'brand' | 'green' | 'blue' | 'purple' | 'yellow' | 'red';
type Kpi = { label: string; value: string; icon: ReactNode; tint: Tint };

const LINKS: { key: ModuleKey; href: string; label: string; Icon: any; tint: Tint }[] = [
  { key: 'pilgrims', href: '/(tabs)/pilgrims', label: 'Pilgrims', Icon: Users, tint: 'blue' },
  { key: 'bookings', href: '/(tabs)/bookings', label: 'Bookings', Icon: BookOpen, tint: 'green' },
  { key: 'groups', href: '/groups', label: 'Groups', Icon: UsersRound, tint: 'green' },
  { key: 'hotels', href: '/hotels', label: 'Hotels', Icon: Building2, tint: 'blue' },
  { key: 'transport', href: '/transport', label: 'Transport', Icon: Bus, tint: 'purple' },
  { key: 'compliance', href: '/compliance', label: 'Visa', Icon: FileCheck2, tint: 'yellow' },
  { key: 'finance', href: '/(tabs)/finance', label: 'Finance', Icon: DollarSign, tint: 'brand' },
  { key: 'reports', href: '/reports', label: 'Reports', Icon: TrendingUp, tint: 'red' },
  { key: 'marketplace', href: '/(tabs)/market', label: 'Marketplace', Icon: ShoppingBag, tint: 'brand' },
  { key: 'requests', href: '/requests', label: 'Requests', Icon: Inbox, tint: 'blue' },
  { key: 'myBookings', href: '/my-bookings', label: 'My bookings', Icon: Wallet, tint: 'green' },
  { key: 'social', href: '/social', label: 'Social', Icon: Newspaper, tint: 'blue' },
];

const TINT_BG: Record<Tint, string> = {
  brand: colors.brand50, green: colors.green50, blue: colors.blue50, purple: colors.purple50, yellow: colors.yellow50, red: colors.red50,
};
const TINT_FG: Record<Tint, string> = {
  brand: colors.brand600, green: colors.green600, blue: colors.blue600, purple: colors.purple600, yellow: colors.yellow600, red: colors.red600,
};

const pct = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? `${v.toFixed(0)}%` : '—');

export default function HomeTab() {
  const dashboard = useAuthStore((s) => s.dashboard);
  // A traveler's home is the community feed (their own bookings are one tap away in Profile).
  if (dashboard === 'pilgrim') return <SocialScreen />;
  return <Dashboard />;
}

function Dashboard() {
  const router = useRouter();
  const profile = useAuthStore((s) => s.profile);
  const dashboard = useAuthStore((s) => s.dashboard) ?? 'operator';
  const has = (c: string) => hasCapability(profile, c);
  const pending = isPendingOrganization(profile);

  // Only the figures this account may read are requested (no doomed 403s).
  const overview = useApiGet('/reports/overview', undefined, !pending && dashboard === 'operator' && has('reporting:report:read'));
  const visaReport = useApiGet('/reports/visa', undefined, !pending && dashboard === 'operator' && has('reporting:report:read'));
  const hotel = useApiGet('/hotels/stats', undefined, !pending && dashboard === 'hotel' && has('hotel:allotment:read'));
  const transport = useApiGet('/transport/stats', undefined, !pending && dashboard === 'transport' && has('transport:vehicle:read'));
  const visas = useApiGet('/compliance/visas/stats', undefined, !pending && dashboard === 'compliance' && has('visa:application:read'));
  const finance = useApiGet('/finance/stats', undefined, !pending && (dashboard === 'finance' || dashboard === 'hotel' || dashboard === 'transport') && has('finance:report:read'));
  const admin = useApiGet('/admin/stats', undefined, dashboard === 'admin');

  const active = [overview, visaReport, hotel, transport, visas, finance, admin].filter((q) => q.fetchStatus !== 'idle' || q.data !== undefined);
  const { refreshing, onRefresh } = useRefresh(...active);
  const primary = { operator: overview, hotel, transport, compliance: visas, finance, admin, pilgrim: overview }[dashboard];

  let kpis: Kpi[] = [];
  if (dashboard === 'operator') {
    const o = overview.data;
    kpis = [
      { label: 'Pilgrims', value: num(o?.totalPilgrims), icon: <Users />, tint: 'blue' },
      { label: 'Confirmed bookings', value: num(o?.confirmedBookings), icon: <BookOpen />, tint: 'green' },
      { label: 'Open visa cases', value: num(o?.openVisaCases), icon: <FileCheck2 />, tint: 'yellow' },
      { label: 'Visa approval rate', value: pct(visaReport.data?.successRate), icon: <TrendingUp />, tint: 'purple' },
    ];
    if (o?.financeIncluded) {
      kpis.push({ label: 'Collected on invoices', value: formatMoney(o?.revenuePaidCents, o?.currency), icon: <DollarSign />, tint: 'brand' });
      kpis.push({ label: 'Outstanding', value: formatMoney(o?.revenueOutstandingCents, o?.currency), icon: <Wallet />, tint: 'red' });
    }
  } else if (dashboard === 'hotel') {
    const h = hotel.data;
    kpis = [
      { label: 'Hotels', value: num(h?.hotels?.total), icon: <Building2 />, tint: 'blue' },
      { label: 'Rooms available', value: num(h?.rooms?.available), icon: <BookOpen />, tint: 'green' },
      { label: 'Occupancy', value: pct(h?.occupancyRate), icon: <TrendingUp />, tint: 'purple' },
      { label: 'Pending bookings', value: num(h?.bookings?.pending), icon: <FileCheck2 />, tint: 'yellow' },
    ];
  } else if (dashboard === 'transport') {
    const t = transport.data;
    kpis = [
      { label: 'Vehicles', value: num(t?.vehicles?.total), icon: <Bus />, tint: 'purple' },
      { label: 'Available now', value: num(t?.vehicles?.available), icon: <Bus />, tint: 'green' },
      { label: 'Drivers', value: num(t?.drivers?.total), icon: <Users />, tint: 'blue' },
      { label: 'Trips ahead', value: num(t?.assignments ? (t.assignments.scheduled ?? 0) + (t.assignments.confirmed ?? 0) : undefined), icon: <BookOpen />, tint: 'yellow' },
    ];
  } else if (dashboard === 'compliance') {
    const v = visas.data;
    const inProgress = v?.byStatus ? (v.byStatus.SUBMITTED ?? 0) + (v.byStatus.UNDER_REVIEW ?? 0) : undefined;
    kpis = [
      { label: 'Applications', value: num(v?.total), icon: <FileCheck2 />, tint: 'yellow' },
      { label: 'In review', value: num(inProgress), icon: <TrendingUp />, tint: 'blue' },
      { label: 'Approved', value: num(v?.byStatus?.APPROVED), icon: <FileCheck2 />, tint: 'green' },
      // compliance/visas/stats returns a 0–1 ratio.
      { label: 'Approval rate', value: typeof v?.successRate === 'number' ? pct(v.successRate * 100) : '—', icon: <TrendingUp />, tint: 'purple' },
    ];
  } else if (dashboard === 'admin') {
    const a = admin.data;
    kpis = [
      { label: 'Organizations', value: num(a?.tenants?.total), icon: <Globe />, tint: 'blue' },
      { label: 'Users', value: num(a?.users), icon: <Users />, tint: 'green' },
      { label: 'KYC pending', value: num(a?.kyc?.pending), icon: <FileCheck2 />, tint: 'yellow' },
      { label: 'Active listings', value: num(a?.marketplace?.activeListings), icon: <ShoppingBag />, tint: 'purple' },
    ];
  }
  if (finance.data && dashboard !== 'operator') {
    const f = finance.data;
    kpis.push(
      { label: 'Collected on invoices', value: formatMoney(f.paid?.amountCents, f.currency), icon: <DollarSign />, tint: 'brand' },
      { label: `Outstanding (${f.outstanding?.count ?? '—'})`, value: formatMoney(f.outstanding?.amountCents, f.currency), icon: <Wallet />, tint: 'red' },
    );
    if (dashboard === 'finance') kpis.push({ label: `Drafts (${f.draft?.count ?? '—'})`, value: formatMoney(f.draft?.amountCents, f.currency), icon: <FileCheck2 />, tint: 'yellow' });
  }

  const otherMoney = otherCurrencyLines((dashboard === 'operator' ? overview.data : finance.data)?.otherCurrencies);

  const links = LINKS.filter((l) => canOpen(profile, l.key));
  const loading = primary?.isLoading;
  const failed = primary?.isError ? primary : active.find((q) => q.isError);

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: colors.gray50 }} edges={['top']}>
      <ScrollView
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={s.scroll}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={colors.brand500} />}
      >
        <View style={s.greetRow}>
          <View style={s.avatar}><Text style={s.avatarText}>{displayName(profile).charAt(0).toUpperCase()}</Text></View>
          <View style={{ flex: 1 }}>
            <Text style={s.greetSmall}>Welcome back, {displayName(profile)}</Text>
            <Text style={s.greetName} numberOfLines={1}>{profile?.tenant?.name ?? ''}</Text>
          </View>
        </View>

        <ScreenTitle title="Dashboard" subtitle={DASHBOARD_LABEL[dashboard]} />

        {pending ? (
          <Card>
            <Text style={s.notice}>
              Your organization is still being verified. Complete verification on the Umrah Connect website; your workspace opens here once it is approved.
            </Text>
          </Card>
        ) : null}

        {dashboard === 'admin' ? (
          <Card>
            <Text style={s.notice}>Platform administration (organizations, KYC, roles, moderation) is done on the web. These figures are read-only.</Text>
          </Card>
        ) : null}

        {failed ? <ErrorState error={failed.error} onRetry={() => void failed.refetch()} compact /> : null}

        {(kpis.length > 0 && active.length > 0) || loading ? (
          <View style={s.kpiGrid}>
            {loading
              ? [0, 1, 2, 3].map((i) => <View key={i} style={s.kpiCell}><Skeleton h={120} style={{ borderRadius: radius.xl }} /></View>)
              : kpis.map((k) => (
                <View key={k.label} style={s.kpiCell}>
                  <KpiCard label={k.label} value={k.value} icon={k.icon} tint={k.tint} />
                </View>
              ))}
          </View>
        ) : null}

        {otherMoney.map((line) => <Text key={line} style={s.notice}>Also {line}</Text>)}

        {links.length > 0 ? (
          <>
            <SectionTitle>Your workspace</SectionTitle>
            <Card style={{ padding: spacing.md }}>
              <View style={s.linkGrid}>
                {links.map(({ href, label, Icon, tint }) => (
                  <TouchableOpacity key={href} style={s.linkTile} onPress={() => router.push(href as any)} activeOpacity={0.7} accessibilityRole="button">
                    <View style={[s.linkIcon, { backgroundColor: TINT_BG[tint] }]}><Icon color={TINT_FG[tint]} size={20} /></View>
                    <Text style={s.linkLabel}>{label}</Text>
                  </TouchableOpacity>
                ))}
              </View>
            </Card>
          </>
        ) : null}
      </ScrollView>
    </SafeAreaView>
  );
}

const s = StyleSheet.create({
  scroll: { ...page, padding: spacing.lg, gap: spacing.md, paddingBottom: spacing['3xl'] },
  greetRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  avatar: { width: 44, height: 44, borderRadius: radius.full, backgroundColor: colors.brand500, alignItems: 'center', justifyContent: 'center' },
  avatarText: { color: colors.white, fontSize: fontSize.lg, fontWeight: '700' },
  greetSmall: { fontSize: fontSize.xs, color: colors.gray500 },
  greetName: { fontSize: fontSize.base, fontWeight: '600', color: colors.gray800 },
  notice: { fontSize: fontSize.sm, color: colors.gray600, lineHeight: 20 },
  kpiGrid: { flexDirection: 'row', flexWrap: 'wrap', marginHorizontal: -spacing.sm / 2, marginBottom: spacing.md },
  kpiCell: { width: '50%', paddingHorizontal: spacing.sm / 2, marginBottom: spacing.md },
  linkGrid: { flexDirection: 'row', flexWrap: 'wrap' },
  linkTile: { width: '25%', alignItems: 'center', paddingVertical: spacing.md, gap: 6 },
  linkIcon: { width: 44, height: 44, borderRadius: radius.lg, alignItems: 'center', justifyContent: 'center' },
  linkLabel: { fontSize: 11, color: colors.gray700, fontWeight: '500', textAlign: 'center' },
});
