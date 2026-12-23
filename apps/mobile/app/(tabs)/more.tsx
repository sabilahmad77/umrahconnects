import { useRouter } from 'expo-router';
import { Alert, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import Constants from 'expo-constants';
import {
  BookOpen, Bus, Building2, CalendarCheck2, ChevronRight, DollarSign, FileCheck2, FolderOpen, Inbox,
  LogOut, MapPin, MessageCircle, Newspaper, Package, Plane, Settings as SettingsIcon,
  Store, TrendingUp, UserPlus, Users, UsersRound, Wallet,
} from 'lucide-react-native';
import { useSignOut } from '@/hooks/use-api';
import { useAuthStore } from '@/lib/auth-store';
import { canOpen, DASHBOARD_LABEL, displayName, type ModuleKey } from '@/lib/pure/access';
import { testId } from '@/lib/pure/test-id';
import { colors, font, fontSize, page, radius, shadow, spacing } from '@/lib/theme';
import { Text } from '@/components/Type';

type Row = { label: string; Icon: any; href: string; module: ModuleKey };

// Every row is shown only when the server profile opens that module.
const ACCOUNT_ROWS: Row[] = [
  { label: 'Profile & settings', Icon: SettingsIcon, href: '/settings', module: 'settings' },
  { label: 'Messages', Icon: MessageCircle, href: '/messages', module: 'messages' },
  { label: 'Connections', Icon: UserPlus, href: '/connections', module: 'social' },
  { label: 'My bookings', Icon: Wallet, href: '/my-bookings', module: 'myBookings' },
  { label: 'My trips', Icon: Plane, href: '/my-trips', module: 'myTrips' },
  { label: 'Requests', Icon: Inbox, href: '/requests', module: 'requests' },
  { label: 'Social Hub', Icon: Newspaper, href: '/social', module: 'social' },
];

const WORKSPACE_ROWS: Row[] = [
  { label: 'Pilgrims & CRM', Icon: Users, href: '/(tabs)/pilgrims', module: 'pilgrims' },
  { label: 'Bookings', Icon: BookOpen, href: '/(tabs)/bookings', module: 'bookings' },
  { label: 'Packages', Icon: Package, href: '/packages', module: 'packages' },
  { label: 'Trip Groups', Icon: UsersRound, href: '/groups', module: 'groups' },
  { label: 'Hotels', Icon: Building2, href: '/hotels', module: 'hotels' },
  { label: 'Transport', Icon: Bus, href: '/transport', module: 'transport' },
  { label: 'Visa & Compliance', Icon: FileCheck2, href: '/compliance', module: 'compliance' },
  { label: 'Documents', Icon: FolderOpen, href: '/visa-documents', module: 'compliance' },
  { label: 'Finance', Icon: DollarSign, href: '/(tabs)/finance', module: 'finance' },
  { label: 'My listings and quotes', Icon: Store, href: '/my-listings', module: 'myListings' },
  { label: 'Bookings received', Icon: CalendarCheck2, href: '/received-bookings', module: 'receivedBookings' },
  { label: 'Reports', Icon: TrendingUp, href: '/reports', module: 'reports' },
];

export default function ProfileScreen() {
  const router = useRouter();
  const profile = useAuthStore((s) => s.profile);
  const dashboard = useAuthStore((s) => s.dashboard);
  const signOut = useSignOut();
  if (!profile) return null;

  const account = ACCOUNT_ROWS.filter((r) => canOpen(profile, r.module));
  const modules = WORKSPACE_ROWS.filter((r) => canOpen(profile, r.module));

  const handleSignOut = () => Alert.alert('Sign out', 'Are you sure you want to sign out?', [
    { text: 'Cancel', style: 'cancel' },
    // The root navigator removes every signed-in screen from history once the session is cleared.
    { text: 'Sign out', style: 'destructive', onPress: () => signOut.mutate() },
  ]);

  const renderRows = (rows: Row[], tinted: boolean) => (
    <View style={s.cardList}>
      {rows.map((r, i) => (
        <Pressable key={r.label} testID={testId('row', r.label)} onPress={() => router.push(r.href as any)} style={[s.row, i !== rows.length - 1 && s.rowDivider]} accessibilityRole="button">
          <View style={[s.rowIcon, { backgroundColor: tinted ? colors.brand50 : colors.gray100 }]}><r.Icon color={colors.brand500} size={19} /></View>
          <Text style={s.rowLabel}>{r.label}</Text>
          <ChevronRight color={colors.gray300} size={18} />
        </Pressable>
      ))}
    </View>
  );

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: colors.gray50 }} edges={[]}>
      <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ paddingBottom: 120 }}>
        <SafeAreaView edges={['top']} style={{ backgroundColor: colors.brand500 }}>
          <View style={s.header}>
            <View style={s.avatar}>
              <Text style={s.avatarTxt}>{displayName(profile).trim().charAt(0).toUpperCase()}</Text>
            </View>
            <Text style={s.name}>{displayName(profile)}</Text>
            {dashboard ? <View style={s.roleBadge}><Text testID="profile-role" style={s.roleBadgeTxt}>{DASHBOARD_LABEL[dashboard]}</Text></View> : null}
            {profile.tenant?.name ? (
              <View style={s.loc}>
                <MapPin color="rgba(255,255,255,0.7)" size={13} />
                <Text style={s.locTxt}>{profile.tenant.name}</Text>
              </View>
            ) : null}
          </View>
        </SafeAreaView>

        <View style={{ ...page, padding: spacing.lg, gap: spacing.lg, marginTop: -spacing.sm }}>
          {renderRows(account, false)}

          {modules.length > 0 ? (
            <View>
              <Text style={s.section}>Workspace</Text>
              {renderRows(modules, true)}
            </View>
          ) : null}

          <Pressable testID="sign-out" onPress={handleSignOut} style={s.logout} disabled={signOut.isPending} accessibilityRole="button">
            <LogOut color={colors.red600} size={18} /><Text style={s.logoutTxt}>{signOut.isPending ? 'Signing out…' : 'Sign out'}</Text>
          </Pressable>
          <Text style={s.version}>Umrah Connect · v{Constants.expoConfig?.version ?? ''}</Text>
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}

const s = StyleSheet.create({
  header: { alignItems: 'center', paddingBottom: spacing.xl, paddingTop: spacing.sm, gap: 6 },
  avatar: { width: 84, height: 84, borderRadius: 42, backgroundColor: colors.gold500, alignItems: 'center', justifyContent: 'center', borderWidth: 3, borderColor: 'rgba(255,255,255,0.35)' },
  avatarTxt: { fontSize: 34, fontFamily: font.heading, color: colors.brand700 },
  name: { fontSize: fontSize.xl, fontFamily: font.heading, color: colors.white, marginTop: 8 },
  roleBadge: { backgroundColor: 'rgba(255,255,255,0.16)', paddingHorizontal: spacing.md, paddingVertical: 4, borderRadius: radius.full },
  roleBadgeTxt: { fontSize: 12, color: colors.white, fontFamily: font.bodySemi },
  loc: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  locTxt: { fontSize: 12, color: 'rgba(255,255,255,0.75)', fontFamily: font.body },

  section: { fontSize: 11, color: colors.gray500, fontFamily: font.bodySemi, textTransform: 'uppercase', letterSpacing: 0.5, paddingHorizontal: spacing.sm, marginBottom: spacing.sm },
  cardList: { backgroundColor: colors.white, borderRadius: radius.xl, borderWidth: 1, borderColor: colors.gray100, overflow: 'hidden', ...shadow.card },
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, paddingHorizontal: spacing.lg, paddingVertical: spacing.md },
  rowDivider: { borderBottomWidth: 1, borderBottomColor: colors.gray100 },
  rowIcon: { width: 36, height: 36, borderRadius: radius.md, alignItems: 'center', justifyContent: 'center' },
  rowLabel: { flex: 1, fontSize: fontSize.base, color: colors.gray800, fontFamily: font.bodyMedium },


  logout: { flexDirection: 'row', justifyContent: 'center', alignItems: 'center', gap: spacing.sm, padding: spacing.lg, backgroundColor: colors.red50, borderRadius: radius.xl },
  logoutTxt: { color: colors.red600, fontFamily: font.bodySemi, fontSize: fontSize.base },
  version: { textAlign: 'center', fontSize: 11, color: colors.gray400, fontFamily: font.body },
});
