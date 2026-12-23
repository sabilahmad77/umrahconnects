import { useState } from 'react';
import { useRouter } from 'expo-router';
import { ActivityIndicator, Alert, FlatList, Modal, Pressable, RefreshControl, StyleSheet, View } from 'react-native';
import { CalendarDays, Plus, UsersRound, X } from 'lucide-react-native';
import { Card, StatusBadge } from '@/components/UI';
import { ListState, num, RequireModule, useRefresh } from '@/components/States';
import { PagedFooter, SearchField, useDebounced } from '@/components/ListControls';
import { describeApiError } from '@/lib/api';
import { useAuthStore } from '@/lib/auth-store';
import { hasCapability } from '@/lib/pure/access';

import { dayRange, typedDay } from '@/lib/pure/dates';
import { groupStatusLabel } from '@/components/groups/Manage';
import { searchParam } from '@/lib/pure/lists';
import { useCreateGroup, useGroupStats, usePagedList } from '@/hooks/use-api';
import { testId } from '@/lib/pure/test-id';
import { colors, fontSize, page, radius, spacing } from '@/lib/theme';
import { FormScroll, SheetBody } from '@/components/Keyboard';
import { Text, TextInput } from '@/components/Type';

const STATUS_TONE: Record<string, any> = {
  PLANNING: 'gray', CONFIRMED: 'green', ACTIVE: 'brand', IN_KSA: 'brand', RETURNING: 'blue', COMPLETED: 'purple', CANCELLED: 'red',
};

export default function GroupsRoute() {
  return <RequireModule module="groups"><GroupsScreen /></RequireModule>;
}

function GroupsScreen() {
  const canManage = hasCapability(useAuthStore((st) => st.profile), 'crm:pilgrim:update');
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const query = searchParam(useDebounced(search));
  // The server searches and pages, so a group past the first page is still found.
  const list = usePagedList(['groups', 'list'], '/groups', { search: query });
  const stats = useGroupStats();
  const items: any[] = list.items;
  const { refreshing, onRefresh } = useRefresh(list, stats);

  return (
    <View style={{ flex: 1, backgroundColor: colors.gray50 }}>
      <FlatList
        contentContainerStyle={{ ...page, padding: spacing.lg, paddingBottom: 120 }}
        data={items}
        keyExtractor={(it) => it.id}
        keyboardShouldPersistTaps="handled"
        ListHeaderComponent={
          <View style={{ gap: spacing.md, marginBottom: spacing.md }}>
            <View style={{ flexDirection: 'row', gap: spacing.md }}>
              <Card style={{ flex: 1, alignItems: 'center' }}>
                <Text style={s.statValue}>{num(stats.data?.total)}</Text>
                <Text style={s.statLabel}>Total</Text>
              </Card>
              <Card style={{ flex: 1, alignItems: 'center' }}>
                <Text style={[s.statValue, { color: colors.green600 }]}>{num(stats.data?.active)}</Text>
                <Text style={s.statLabel}>Active</Text>
              </Card>
              <Card style={{ flex: 1, alignItems: 'center' }}>
                <Text style={[s.statValue, { color: colors.purple600 }]}>{num(stats.data?.completed)}</Text>
                <Text style={s.statLabel}>Done</Text>
              </Card>
            </View>
            <SearchField value={search} onChangeText={setSearch} placeholder="Search groups by name…" />
          </View>
        }
        ItemSeparatorComponent={() => <View style={{ height: spacing.sm }} />}
        renderItem={({ item }) => {
          const enrolled = typeof item.enrolledCount === 'number' ? item.enrolledCount : null;
          const pct = item.capacity && enrolled != null ? Math.min(100, Math.round((enrolled / item.capacity) * 100)) : 0;
          return (
            <Pressable onPress={() => router.push({ pathname: '/group/[id]', params: { id: item.id } })} accessibilityRole="button" accessibilityLabel={`Open ${item.name}`}>
            <Card>
              <View style={{ flexDirection: 'row', gap: spacing.md, alignItems: 'flex-start' }}>
                <View style={s.iconBox}><UsersRound color={colors.brand600} size={22} /></View>
                <View style={{ flex: 1 }}>
                  <Text style={s.name}>{item.name}</Text>
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4, marginTop: 4 }}>
                    <CalendarDays color={colors.gray400} size={12} />
                    <Text style={s.meta}>
                      {dayRange(item.departureDate, item.returnDate) || 'Dates to be confirmed'}
                    </Text>
                  </View>
                </View>
                <StatusBadge label={groupStatusLabel(item.status)} tone={STATUS_TONE[item.status] ?? 'gray'} />
              </View>
              <View style={{ marginTop: spacing.md }}>
                <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
                  <Text style={s.meta}>Capacity</Text>
                  <Text style={s.metaBold}>{num(enrolled)} / {num(item.capacity)}</Text>
                </View>
                <View style={s.bar}>
                  <View style={[s.barFill, { width: `${pct}%` }]} />
                </View>
              </View>
            </Card>
            </Pressable>
          );
        }}
        ListEmptyComponent={
          <ListState query={list} empty={{ icon: <UsersRound color={colors.gray300} size={40} />, title: query ? 'No groups match your search' : 'No groups yet', subtitle: !query && canManage ? 'Tap + to create your first group.' : undefined }} />
        }
        ListFooterComponent={
          <PagedFooter loaded={items.length} total={list.total} hasMore={!!list.hasNextPage} loading={list.isFetchingNextPage} failed={list.isFetchNextPageError} onMore={() => void list.fetchNextPage()} />
        }
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} />}
      />

      {canManage ? (
        <Pressable testID="add" style={s.fab} onPress={() => setOpen(true)} accessibilityRole="button" accessibilityLabel="Create group">
          <Plus color={colors.white} size={24} />
        </Pressable>
      ) : null}

      {open && <AddGroupModal onClose={() => setOpen(false)} />}
    </View>
  );
}

function AddGroupModal({ onClose }: { onClose: () => void }) {
  const [name, setName] = useState('');
  const [type, setType] = useState('UMRAH');
  const [capacity, setCapacity] = useState('30');
  const [departureDate, setDepartureDate] = useState('');
  const [returnDate, setReturnDate] = useState('');
  const [isPublic, setIsPublic] = useState(false);
  const createM = useCreateGroup();

  const submit = async () => {
    if (!name.trim()) return Alert.alert('Group name required');
    const from = typedDay(departureDate);
    const to = typedDay(returnDate);
    if (from === null || to === null) return Alert.alert('Check the dates', 'Enter dates as YYYY-MM-DD.');
    if (from && to && to < from) return Alert.alert('Check the dates', 'The return date is before the departure date.');
    const places = Number(capacity);
    if (!Number.isInteger(places) || places < 1) return Alert.alert('Check the capacity', 'Enter how many travelers fit, as a whole number.');
    try {
      await createM.mutateAsync({
        name: name.trim(),
        tripType: type,
        capacity: places,
        departureDate: from,
        returnDate: to,
        visibility: isPublic ? 'PUBLIC' : 'PRIVATE',
      });
      onClose();
      Alert.alert('Group created');
    } catch (e) {
      Alert.alert('Could not create group', describeApiError(e).message);
    }
  };

  return (
    <Modal visible animationType="slide" presentationStyle="formSheet" onRequestClose={() => { if (!createM.isPending) onClose(); }}>
      <SheetBody>
        <View style={s.modalHeader}>
          <Pressable testID="sheet-close" onPress={onClose} disabled={createM.isPending} accessibilityRole="button" accessibilityLabel="Close" hitSlop={8}><X size={24} color={colors.gray600} /></Pressable>
          <Text style={s.modalTitle}>New group</Text>
          <Pressable testID="sheet-submit" onPress={submit} disabled={createM.isPending} accessibilityRole="button" accessibilityLabel="Save group" accessibilityState={{ disabled: createM.isPending, busy: createM.isPending }}>
            {createM.isPending ? <ActivityIndicator color={colors.brand600} /> : <Text style={s.postBtn}>Save</Text>}
          </Pressable>
        </View>
        <FormScroll contentContainerStyle={{ ...page, padding: spacing.lg, gap: spacing.md }}>
          <Field label="Group name *" value={name} onChangeText={setName} placeholder="Eid Umrah 2026" />
          <View>
            <Text style={s.fieldLabel}>Type</Text>
            <View style={{ flexDirection: 'row', gap: 6 }}>
              {['UMRAH', 'HAJJ', 'ZIYARAT', 'OTHER'].map(t => (
                <Pressable key={t} accessibilityRole="button" accessibilityState={{ selected: type === t }} onPress={() => setType(t)} style={[s.chip, type === t && s.chipActive]}>
                  <Text style={[s.chipText, type === t && s.chipTextActive]}>{t}</Text>
                </Pressable>
              ))}
            </View>
          </View>
          <View style={{ flexDirection: 'row', gap: spacing.sm }}>
            <View style={{ flex: 1 }}><Field label="Departure (YYYY-MM-DD)" keyboardType="numbers-and-punctuation" value={departureDate} onChangeText={setDepartureDate} /></View>
            <View style={{ flex: 1 }}><Field label="Return (YYYY-MM-DD)" keyboardType="numbers-and-punctuation" value={returnDate} onChangeText={setReturnDate} /></View>
          </View>
          <View style={{ flexDirection: 'row', gap: spacing.sm }}>
            <View style={{ flex: 1 }}><Field label="Capacity" value={capacity} onChangeText={setCapacity} keyboardType="numeric" /></View>
            <View style={{ flex: 1 }}>
              <Text style={s.fieldLabel}>Visibility</Text>
              <View style={{ flexDirection: 'row', gap: 6 }}>
                <Pressable accessibilityRole="button" accessibilityState={{ selected: isPublic }} onPress={() => setIsPublic(true)} style={[s.chip, isPublic && s.chipActive]}>
                  <Text style={[s.chipText, isPublic && s.chipTextActive]}>Public</Text>
                </Pressable>
                <Pressable accessibilityRole="button" accessibilityState={{ selected: !isPublic }} onPress={() => setIsPublic(false)} style={[s.chip, !isPublic && s.chipActive]}>
                  <Text style={[s.chipText, !isPublic && s.chipTextActive]}>Private</Text>
                </Pressable>
              </View>
            </View>
          </View>
        </FormScroll>
      </SheetBody>
    </Modal>
  );
}

function Field({ label, ...rest }: any) {
  return (
    <View>
      <Text style={s.fieldLabel}>{label}</Text>
      <TextInput testID={testId('field', label)} accessibilityLabel={label} {...rest} placeholderTextColor={colors.gray400} style={s.input} />
    </View>
  );
}

const s = StyleSheet.create({
  statValue: { fontSize: fontSize['2xl'], fontWeight: '700', color: colors.gray900 },
  statLabel: { fontSize: fontSize.xs, color: colors.gray500, marginTop: 2 },
  iconBox: { width: 42, height: 42, borderRadius: radius.lg, backgroundColor: colors.brand50, alignItems: 'center', justifyContent: 'center' },
  name: { fontSize: fontSize.base, fontWeight: '700', color: colors.gray900 },
  meta: { fontSize: fontSize.xs, color: colors.gray500 },
  metaBold: { fontSize: fontSize.xs, color: colors.gray700, fontWeight: '700' },
  bar: { height: 6, backgroundColor: colors.gray100, borderRadius: 999, marginTop: 6, overflow: 'hidden' },
  barFill: { height: '100%', backgroundColor: colors.brand500, borderRadius: 999 },

  fab: {
    position: 'absolute', bottom: 24, right: 24,
    width: 56, height: 56, borderRadius: 28,
    backgroundColor: colors.brand500, alignItems: 'center', justifyContent: 'center',
    shadowColor: colors.brand500, shadowOpacity: 0.4, shadowRadius: 12, shadowOffset: { width: 0, height: 6 }, elevation: 8,
  },
  modalHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', padding: spacing.md, borderBottomWidth: 1, borderBottomColor: colors.gray100, backgroundColor: colors.white },
  modalTitle: { fontSize: fontSize.base, fontWeight: '700', color: colors.gray900 },
  postBtn: { color: colors.brand600, fontWeight: '700', fontSize: fontSize.base },
  fieldLabel: { fontSize: 11, fontWeight: '700', color: colors.gray600, textTransform: 'uppercase', letterSpacing: 0.5, marginBottom: 6 },
  input: {
    backgroundColor: colors.white, borderRadius: radius.lg, borderWidth: 1, borderColor: colors.gray200,
    paddingHorizontal: spacing.md, paddingVertical: 12, fontSize: fontSize.sm, color: colors.gray900,
  },
  chip: { paddingHorizontal: 10, paddingVertical: 8, borderRadius: radius.lg, backgroundColor: colors.white, borderWidth: 1, borderColor: colors.gray200 },
  chipActive: { backgroundColor: colors.brand50, borderColor: colors.brand500 },
  chipText: { fontSize: fontSize.xs, color: colors.gray600, fontWeight: '600' },
  chipTextActive: { color: colors.brand700 },
});
