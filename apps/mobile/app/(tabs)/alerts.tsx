import { useMemo, useState } from 'react';
import { useRouter } from 'expo-router';
import { FlatList, Pressable, RefreshControl, StyleSheet, View } from 'react-native';
import {
  BadgeCheck, Bell, CheckCheck, CheckCircle2, FileCheck2, Heart, MessageCircle, Tag, UserPlus,
} from 'lucide-react-native';
import { GreenHeader, ChipTabs } from '@/components/brand';
import { useMarkAllRead, useMarkNotificationsRead, useNotifications } from '@/hooks/use-api';
import { PagedFooter } from '@/components/ListControls';
import { ListState, useRefresh } from '@/components/States';
import { useAuthStore } from '@/lib/auth-store';
import { canOpen, type ModuleKey } from '@/lib/pure/access';
import { appRouteForLink } from '@/lib/pure/workflow';
import { colors, font, fontSize, page, radius, shadow, spacing } from '@/lib/theme';
import { Text } from '@/components/Type';

type Group = 'all' | 'bookings' | 'payments' | 'offers';

type Note = {
  id: string; group: Exclude<Group, 'all'> | 'social'; title: string; body: string;
  time: string; read?: boolean; route: string | null; kind: 'success' | 'payment' | 'doc' | 'offer' | 'like' | 'comment' | 'connect' | 'info';
};

/** The module a notification's screen belongs to: the API re-checks anyway, but a doomed link is not offered. */
const ROUTE_MODULE: readonly [string, ModuleKey][] = [
  ['/visa/', 'compliance'], ['/visa-request/', 'compliance'], ['/booking/', 'bookings'], ['/request/', 'requests'],
  ['/listing/', 'marketplace'], ['/(tabs)/market', 'marketplace'], ['/my-listings', 'myListings'], ['/invoice/', 'finance'], ['/(tabs)/finance', 'finance'], ['/messages', 'messages'],
  ['/social', 'social'], ['/group/', 'myGroups'], ['/connections', 'social'],
  ['/hotel-bookings', 'hotels'], ['/trips', 'transport'], ['/my-bookings', 'myBookings'], ['/my-trips', 'myTrips'], ['/my-invoice/', 'myTrips'],
  ['/pilgrim/', 'pilgrims'], ['/my-listings', 'myListings'], ['/settings', 'settings'],
];

const ICONS: Record<Note['kind'], { Icon: any; bg: string; fg: string }> = {
  success: { Icon: CheckCircle2, bg: '#E6F4EC', fg: colors.green500 },
  payment: { Icon: BadgeCheck,   bg: '#E6F4EC', fg: colors.green600 },
  doc:     { Icon: FileCheck2,   bg: '#FBF1DC', fg: colors.yellow600 },
  offer:   { Icon: Tag,          bg: '#F7E7E7', fg: colors.red500 },
  like:    { Icon: Heart,        bg: '#F7E7E7', fg: colors.red500 },
  comment: { Icon: MessageCircle,bg: '#E6EEFB', fg: colors.blue500 },
  info:    { Icon: Bell,         bg: '#E7EFEC', fg: colors.brand500 },
  connect: { Icon: UserPlus,     bg: '#E7EFEC', fg: colors.brand500 },
};

export default function AlertsScreen() {
  const router = useRouter();
  const profile = useAuthStore((st) => st.profile);
  const [tab, setTab] = useState<Group>('all');
  const notifs = useNotifications();
  const markAll = useMarkAllRead();
  const markOne = useMarkNotificationsRead();
  const { refreshing, onRefresh } = useRefresh(notifs);
  const unread = notifs.unread;

  // Map backend notifications → Note shape (REAL data only; no fake samples)
  const kindOf = (type?: string): Note['kind'] => {
    const v = (type ?? '').toUpperCase();
    if (v.includes('BOOK')) return 'success';
    if (v.includes('PAY')) return 'payment';
    if (v.includes('DOC') || v.includes('VISA')) return 'doc';
    if (v.includes('OFFER')) return 'offer';
    if (v.includes('LIKE') || v.includes('REACT')) return 'like';
    if (v.includes('COMMENT')) return 'comment';
    return v.includes('CONNECTION') ? 'connect' : 'info';
  };
  const groupOf = (type?: string): Note['group'] => {
    const v = (type ?? '').toUpperCase();
    if (v.includes('BOOK')) return 'bookings';
    if (v.includes('PAY')) return 'payments';
    if (v.includes('OFFER')) return 'offers';
    return 'social';
  };
  const items = useMemo<Note[]>(() => {
    const real: Note[] = notifs.items.map((n: any, i: number) => ({
      id: n.id ?? `r${i}`,
      group: groupOf(n.type),
      kind: kindOf(n.type),
      title: n.title ?? n.type ?? 'Notification',
      body: n.body ?? n.message ?? '',
      time: n.createdAt ? new Date(n.createdAt).toLocaleString() : '',
      read: !!n.readAt,
      route: (() => {
        const route = appRouteForLink(n.link);
        const module = route ? ROUTE_MODULE.find(([prefix]) => route.startsWith(prefix))?.[1] : undefined;
        return route && module && canOpen(profile, module) ? route : null;
      })(),
    }));
    return tab === 'all' ? real : real.filter((n) => n.group === tab);
  }, [notifs.items, tab, profile]);

  return (
    <View style={{ flex: 1, backgroundColor: colors.gray50 }}>
      <GreenHeader
        title="Notifications"
        subtitle={typeof unread === 'number' ? `${unread} unread` : undefined}
        right={
          unread ? (
            <Pressable onPress={() => markAll.mutate()} hitSlop={8} accessibilityRole="button" accessibilityLabel="Mark all as read">
              <CheckCheck color={colors.white} size={20} />
            </Pressable>
          ) : null
        }
      />
      <ChipTabs
        value={tab}
        onChange={setTab}
        tabs={[
          { key: 'all', label: 'All' },
          { key: 'bookings', label: 'Bookings' },
          { key: 'payments', label: 'Payments' },
          { key: 'offers', label: 'Offers' },
        ]}
      />

      <FlatList
        keyboardShouldPersistTaps="handled"
        data={items}
        keyExtractor={(n) => n.id}
        contentContainerStyle={{ ...page, padding: spacing.lg, gap: spacing.sm, paddingBottom: 120 }}
        renderItem={({ item }) => {
          const cfg = ICONS[item.kind];
          return (
            <Pressable
              style={[s.row, !item.read && s.unread]}
              onPress={() => {
                if (!item.read) markOne.mutate([item.id]);
                if (item.route) router.push(item.route as any);
              }}
              accessibilityRole="button"
              accessibilityLabel={`${item.title}${item.read ? '' : ', unread'}`}
            >
              <View style={[s.icon, { backgroundColor: cfg.bg }]}>
                <cfg.Icon color={cfg.fg} size={20} />
              </View>
              <View style={{ flex: 1 }}>
                <Text style={s.title}>{item.title}</Text>
                <Text style={s.body} numberOfLines={2}>{item.body}</Text>
              </View>
              <View style={{ alignItems: 'flex-end', gap: 6 }}>
                <Text style={s.time}>{item.time}</Text>
                {!item.read && <View style={s.dot} />}
              </View>
            </Pressable>
          );
        }}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} />}
        ListEmptyComponent={
          <ListState query={notifs} skeletonHeight={64} skeletons={5}
            empty={{ icon: <Bell color={colors.gray300} size={40} />, title: tab === 'all' ? "You're all caught up" : 'Nothing in this category' }} />
        }
        ListFooterComponent={<PagedFooter loaded={notifs.items.length} total={tab === 'all' ? notifs.total : undefined} hasMore={!!notifs.hasNextPage} loading={notifs.isFetchingNextPage} failed={notifs.isFetchNextPageError} onMore={() => void notifs.fetchNextPage()} />}
      />
    </View>
  );
}

const s = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, backgroundColor: colors.white, borderRadius: radius.lg, padding: spacing.md, borderWidth: 1, borderColor: colors.gray100, ...shadow.card },
  unread: { borderColor: colors.brand100, backgroundColor: '#FCFBF8' },
  icon: { width: 44, height: 44, borderRadius: radius.full, alignItems: 'center', justifyContent: 'center' },
  title: { fontSize: fontSize.sm, fontFamily: font.headingSemi, color: colors.gray900 },
  body: { fontSize: 12, color: colors.gray500, fontFamily: font.body, marginTop: 2, lineHeight: 16 },
  time: { fontSize: 10, color: colors.gray400, fontFamily: font.body },
  dot: { width: 8, height: 8, borderRadius: 4, backgroundColor: colors.gold500 },
});
