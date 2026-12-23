import { useRef, useState } from 'react';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { ActivityIndicator, Alert, FlatList, Modal, Pressable, RefreshControl, ScrollView, StyleSheet, View } from 'react-native';
import { FileCheck2, FolderOpen, Plus, X } from 'lucide-react-native';
import { Card, StatusBadge } from '@/components/UI';
import { ErrorState, ListState, num, RequireModule, useRefresh } from '@/components/States';
import { ChipPicker, Field, FormSheet } from '@/components/Forms';
import { ExpiringNotice, FilterChips, PagedFooter, SearchField, useDebounced } from '@/components/ListControls';
import { useCreateVisa, useCreateVisaRequest, usePagedList, useVisaStats } from '@/hooks/use-api';
import { describeApiError } from '@/lib/api';
import { useAuthStore } from '@/lib/auth-store';
import { hasCapability } from '@/lib/pure/access';
import { humanize } from '@/lib/pure/documents';
import { showDay } from '@/lib/pure/dates';
import { TICKET_CATEGORIES, TICKET_PRIORITIES, TICKET_STATUSES } from '@/lib/pure/workflow';
import { searchParam } from '@/lib/pure/lists';
import { testId } from '@/lib/pure/test-id';
import { colors, fontSize, page, radius, spacing } from '@/lib/theme';

import { VISA_STATUS_TONE as STATUS_TONE } from './visa/[id]';
import { REQUEST_TONE } from './visa-request/[id]';
import { FormScroll, SheetBody } from '@/components/Keyboard';
import { Text, TextInput } from '@/components/Type';

const VISA_STATUSES = ['NOT_STARTED', 'DOCUMENTS_COLLECTING', 'SUBMITTED', 'UNDER_REVIEW', 'APPROVED', 'REJECTED', 'EXPIRED', 'CANCELLED'];

export default function ComplianceRoute() {
  return <RequireModule module="compliance"><ComplianceScreen /></RequireModule>;
}

/** Visa applications (GET /compliance/visas) and visa service requests (GET /visa-requests), status read from the server. */
function ComplianceScreen() {
  const router = useRouter();
  const profile = useAuthStore((st) => st.profile);
  const canSubmit = hasCapability(profile, 'visa:application:submit');
  const [tab, setTab] = useState<'applications' | 'requests'>('applications');
  const expiring = useLocalSearchParams<{ expiring?: string }>().expiring === '1' && tab === 'applications';
  const [open, setOpen] = useState(false);
  const [creatingTicket, setCreatingTicket] = useState(false);
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState<string | null>(null);
  const query = useDebounced(search.trim());
  const list = usePagedList(['compliance', 'visas'], '/compliance/visas', { search: query || undefined, status: status ?? undefined, expiring: expiring || undefined }, { enabled: tab === 'applications' });
  const stats = useVisaStats();
  const requests = usePagedList(['visa-requests'], '/visa-requests', { q: query || undefined, status: status ?? undefined }, { enabled: tab === 'requests' });
  const active = tab === 'applications' ? list : requests;
  const { refreshing, onRefresh } = useRefresh(active, stats);
  const items: any[] = active.items;
  const filtered = !!query || !!status;
  const rate = typeof stats.data?.successRate === 'number' ? `${(stats.data.successRate * 100).toFixed(0)}%` : '—';

  return (
    <View style={{ flex: 1, backgroundColor: colors.gray50 }}>
      <FlatList
        contentContainerStyle={{ ...page, padding: spacing.lg, paddingBottom: 120 }}
        data={items}
        keyExtractor={(it) => it.id}
        keyboardShouldPersistTaps="handled"
        ListHeaderComponent={
          <View style={{ gap: spacing.md, marginBottom: spacing.md }}>
            {stats.isError ? <ErrorState error={stats.error} onRetry={() => void stats.refetch()} compact /> : (
              <View style={{ flexDirection: 'row', gap: spacing.md }}>
                <Card style={{ flex: 1, alignItems: 'center' }}>
                  <Text style={s.statValue}>{num(stats.data?.total)}</Text>
                  <Text style={s.statLabel}>Applications</Text>
                </Card>
                <Card style={{ flex: 1, alignItems: 'center' }}>
                  <Text style={[s.statValue, { color: colors.green600 }]}>{num(stats.data?.byStatus?.APPROVED)}</Text>
                  <Text style={s.statLabel}>Approved</Text>
                </Card>
                <Card style={{ flex: 1, alignItems: 'center' }}>
                  <Text style={[s.statValue, { color: colors.purple600 }]}>{rate}</Text>
                  <Text style={s.statLabel}>Approval rate</Text>
                </Card>
              </View>
            )}
            <View style={s.segment}>
              {(['applications', 'requests'] as const).map((k) => (
                <Pressable key={k} testID={testId('tab', k)} onPress={() => { setTab(k); setStatus(null); }} style={[s.segBtn, tab === k && s.segBtnActive]} accessibilityRole="tab" accessibilityState={{ selected: tab === k }}>
                  <Text style={[s.segText, tab === k && s.segTextActive]}>{k === 'applications' ? 'Visa applications' : 'Service requests'}</Text>
                </Pressable>
              ))}
            </View>
            <SearchField value={search} onChangeText={setSearch} placeholder={tab === 'applications' ? 'Search name, passport or reference…' : 'Search tickets…'} />
            {expiring ? <ExpiringNotice text="Approved visas that expire within 30 days, the earliest first." onShowAll={() => router.setParams({ expiring: '' })} /> : <FilterChips options={tab === 'applications' ? VISA_STATUSES : TICKET_STATUSES} value={status} onChange={setStatus} />}
            <Pressable onPress={() => router.push('/visa-documents' as any)} style={s.register} accessibilityRole="button">
              <FolderOpen color={colors.brand600} size={18} />
              <Text style={s.registerText}>All documents</Text>
            </Pressable>
          </View>
        }
        ItemSeparatorComponent={() => <View style={{ height: spacing.sm }} />}
        renderItem={({ item }) => tab === 'applications' ? (
          <Pressable onPress={() => router.push({ pathname: '/visa/[id]', params: { id: item.id } } as any)} accessibilityRole="button">
          <Card>
            <View style={{ flexDirection: 'row', gap: spacing.md, alignItems: 'center' }}>
              <View style={s.iconBox}><FileCheck2 color={colors.yellow600} size={22} /></View>
              <View style={{ flex: 1 }}>
                <Text style={s.name}>{[item.pilgrim?.firstNameEn, item.pilgrim?.lastNameEn].filter(Boolean).join(' ') || item.applicantName || item.externalRef || item.id.slice(0, 8)}</Text>
                <Text style={s.meta}>{item.visaType ?? 'Visa'} · {String(item.regulatorySystem ?? '').replace(/_/g, ' ')}</Text>
                {expiring ? <Text style={[s.meta, { color: colors.red600 }]}>Expires {showDay(item.expiresAt)}</Text> : null}
                {item.submittedAt ? <Text style={s.meta}>Submitted {new Date(item.submittedAt).toLocaleDateString()}</Text> : null}
              </View>
              <StatusBadge label={item.status?.replace(/_/g, ' ') ?? '—'} tone={STATUS_TONE[item.status] ?? 'gray'} />
            </View>
          </Card>
          </Pressable>
        ) : (
          <Pressable onPress={() => router.push({ pathname: '/visa-request/[id]', params: { id: item.id } } as any)} accessibilityRole="button">
          <Card>
            <View style={{ flexDirection: 'row', gap: spacing.md, alignItems: 'center' }}>
              <View style={{ flex: 1 }}>
                <Text style={s.name} numberOfLines={2}>{item.ticketNumber ? `${item.ticketNumber} · ` : ''}{item.subject}</Text>
                <Text style={s.meta}>
                  {item.priority ? `${item.priority} · ` : ''}{item.dueAt ? `Due ${new Date(item.dueAt).toLocaleDateString()}` : 'No due date'}
                  {item.isOverdue ? ' · Overdue' : ''}
                </Text>
              </View>
              <StatusBadge label={item.status?.replace(/_/g, ' ') ?? '—'} tone={REQUEST_TONE[item.status] ?? 'gray'} />
            </View>
          </Card>
          </Pressable>
        )}
        ListEmptyComponent={
          <ListState query={active} skeletonHeight={72}
            empty={filtered
              ? { icon: <FileCheck2 color={colors.gray300} size={40} />, title: 'Nothing matches your search' }
              : expiring
              ? { icon: <FileCheck2 color={colors.gray300} size={40} />, title: 'No visa expires soon' }
              : tab === 'applications'
              ? { icon: <FileCheck2 color={colors.gray300} size={40} />, title: 'No visa applications', subtitle: canSubmit ? 'Tap + to start one.' : undefined }
              : { icon: <FileCheck2 color={colors.gray300} size={40} />, title: 'No service requests', subtitle: canSubmit ? 'Tap + to open one.' : undefined }} />
        }
        ListFooterComponent={
          <PagedFooter loaded={items.length} total={active.total} hasMore={!!active.hasNextPage} loading={active.isFetchingNextPage} failed={active.isFetchNextPageError} onMore={() => void active.fetchNextPage()} />
        }
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} />}
      />

      {canSubmit ? (
        <Pressable testID="add" style={s.fab} onPress={() => (tab === 'applications' ? setOpen(true) : setCreatingTicket(true))} accessibilityRole="button" accessibilityLabel={tab === 'applications' ? 'New visa application' : 'New service request'}>
          <Plus color={colors.white} size={24} />
        </Pressable>
      ) : null}

      {open && <AddVisaModal onClose={() => setOpen(false)} />}
      {creatingTicket && <AddTicketSheet onClose={() => setCreatingTicket(false)} />}
    </View>
  );
}

function AddTicketSheet({ onClose }: { onClose: () => void }) {
  const create = useCreateVisaRequest();
  const [subject, setSubject] = useState('');
  const [description, setDescription] = useState('');
  const [priority, setPriority] = useState<string>('NORMAL');
  const [category, setCategory] = useState<string>('OTHER');
  const [touched, setTouched] = useState(false);
  const [serverError, setServerError] = useState<string | null>(null);
  // The same details retried keep one key, so a lost response cannot open the ticket twice.
  const attempt = useRef<{ body: string; key: string } | null>(null);
  const subjectError = subject.trim().length < 3 ? 'At least 3 characters.' : null;

  const submit = async () => {
    setTouched(true);
    if (subjectError || create.isPending) return;
    const vars = { subject: subject.trim(), description: description.trim() || undefined, priority, category };
    const body = JSON.stringify(vars);
    if (attempt.current?.body !== body) attempt.current = { body, key: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}` };
    setServerError(null);
    try {
      await create.mutateAsync({ ...vars, idempotencyKey: attempt.current.key });
      onClose();
    } catch (e) {
      setServerError(describeApiError(e).message);
    }
  };

  return (
    <FormSheet title="New service request" cta="Open" busy={create.isPending} error={serverError} onClose={onClose} onSubmit={() => void submit()}>
      <Field label="Subject *" value={subject} onChangeText={setSubject} maxLength={200} error={touched ? subjectError : null} />
      <Field label="Description" value={description} onChangeText={setDescription} multiline maxLength={5000} />
      <ChipPicker label="Priority" options={TICKET_PRIORITIES} value={priority} onChange={setPriority} format={humanize} />
      <ChipPicker label="Category" options={TICKET_CATEGORIES} value={category} onChange={setCategory} format={humanize} />
    </FormSheet>
  );
}

function AddVisaModal({ onClose }: { onClose: () => void }) {
  const [visaType, setVisaType] = useState('UMRAH');
  const [country, setCountry] = useState('SA');
  const [system, setSystem] = useState('NUSUK_MASAR');
  const createM = useCreateVisa();
  const [search, setSearch] = useState('');
  const pilgrims = usePagedList(['pilgrims', 'visa'], '/pilgrims', { search: searchParam(useDebounced(search)) });
  // The chosen traveler stays in view when a new search no longer finds them.
  const [chosen, setChosen] = useState<any>(null);
  const pilgrimId: string = chosen?.id ?? '';
  const pilgrimList: any[] = chosen && !pilgrims.items.some((p) => p.id === chosen.id) ? [chosen, ...pilgrims.items] : pilgrims.items;

  const submit = async () => {
    if (!pilgrimId) return Alert.alert('Select a pilgrim');
    try {
      await createM.mutateAsync({
        pilgrimId, visaType, destinationCountry: country.trim() || undefined, regulatorySystem: system,
      });
      onClose();
      Alert.alert('Visa application created');
    } catch (e) {
      Alert.alert('Could not create visa application', describeApiError(e).message);
    }
  };

  return (
    <Modal visible animationType="slide" presentationStyle="formSheet" onRequestClose={() => { if (!createM.isPending) onClose(); }}>
      <SheetBody>
        <View style={s.modalHeader}>
          <Pressable testID="sheet-close" onPress={onClose} disabled={createM.isPending} accessibilityRole="button" accessibilityLabel="Close" hitSlop={8}><X size={24} color={colors.gray600} /></Pressable>
          <Text style={s.modalTitle}>New visa application</Text>
          <Pressable testID="sheet-submit" onPress={submit} disabled={createM.isPending} accessibilityRole="button" accessibilityLabel="Save visa application" accessibilityState={{ disabled: createM.isPending, busy: createM.isPending }}>
            {createM.isPending ? <ActivityIndicator color={colors.brand600} /> : <Text style={s.postBtn}>Save</Text>}
          </Pressable>
        </View>
        <FormScroll contentContainerStyle={{ ...page, padding: spacing.lg, gap: spacing.md }}>
          <View>
            <Text style={s.fieldLabel}>Pilgrim *</Text>
            <View style={{ marginBottom: 6 }}><SearchField value={search} onChangeText={setSearch} placeholder="Search travelers…" testID="visa-pilgrim-search" /></View>
            <ScrollView horizontal keyboardShouldPersistTaps="handled" showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6 }}>
              {pilgrimList.length === 0 ? (
                <Text style={s.meta}>{pilgrims.isLoading ? 'Loading…' : pilgrims.isError ? 'Your pilgrims could not be loaded. Close this form and try again.' : search.trim() ? 'No traveler matches your search.' : 'No pilgrims yet — add one first.'}</Text>
              ) : pilgrimList.map(p => {
                const name = `${p.firstNameEn ?? p.firstName ?? ''} ${p.lastNameEn ?? p.lastName ?? ''}`.trim() || 'Unnamed';
                return (
                  <Pressable key={p.id} testID="visa-pilgrim" accessibilityRole="button" accessibilityState={{ selected: pilgrimId === p.id }} onPress={() => setChosen(p)} style={[s.chip, pilgrimId === p.id && s.chipActive]}>
                    <Text style={[s.chipText, pilgrimId === p.id && s.chipTextActive]} numberOfLines={1}>{name}</Text>
                  </Pressable>
                );
              })}
              {pilgrims.hasNextPage ? (
                <Pressable testID="visa-pilgrim-more" accessibilityRole="button" disabled={pilgrims.isFetchingNextPage} onPress={() => void pilgrims.fetchNextPage()} style={s.chip}>
                  <Text style={s.chipText}>{pilgrims.isFetchingNextPage ? 'Loading…' : 'Load more'}</Text>
                </Pressable>
              ) : null}
            </ScrollView>
          </View>
          <View>
            <Text style={s.fieldLabel}>Visa type</Text>
            <View style={{ flexDirection: 'row', gap: 6 }}>
              {['UMRAH', 'HAJJ', 'TOURIST', 'BUSINESS'].map(t => (
                <Pressable key={t} accessibilityRole="button" accessibilityState={{ selected: visaType === t }} onPress={() => setVisaType(t)} style={[s.chip, visaType === t && s.chipActive]}>
                  <Text style={[s.chipText, visaType === t && s.chipTextActive]}>{t}</Text>
                </Pressable>
              ))}
            </View>
          </View>
          <View style={{ flexDirection: 'row', gap: spacing.sm }}>
            <View style={{ width: 100 }}>
              <Text style={s.fieldLabel}>Country</Text>
              <TextInput testID="field-country" accessibilityLabel="Country" value={country} onChangeText={setCountry} autoCapitalize="characters" style={s.input} />
            </View>
            <View style={{ flex: 1 }}>
              <Text style={s.fieldLabel}>System</Text>
              <ScrollView horizontal keyboardShouldPersistTaps="handled" showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6 }}>
                {['NUSUK_MASAR', 'SISKOPATUH', 'NAHCON', 'DIYANET', 'TABUNG_HAJI', 'MOTAC'].map(opt => (
                  <Pressable key={opt} accessibilityRole="button" accessibilityState={{ selected: system === opt }} onPress={() => setSystem(opt)} style={[s.chip, system === opt && s.chipActive]}>
                    <Text style={[s.chipText, system === opt && s.chipTextActive]}>{opt.replace('_', ' ')}</Text>
                  </Pressable>
                ))}
              </ScrollView>
            </View>
          </View>
        </FormScroll>
      </SheetBody>
    </Modal>
  );
}

const s = StyleSheet.create({
  segment: { flexDirection: 'row', backgroundColor: colors.gray100, borderRadius: radius.lg, padding: 3 },
  segBtn: { flex: 1, paddingVertical: 8, borderRadius: radius.md, alignItems: 'center' },
  segBtnActive: { backgroundColor: colors.white },
  segText: { fontSize: fontSize.sm, color: colors.gray500, fontWeight: '600' },
  segTextActive: { color: colors.brand600 },
  register: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, backgroundColor: colors.white, borderRadius: radius.lg, padding: spacing.md, borderWidth: 1, borderColor: colors.gray100 },
  registerText: { fontSize: fontSize.sm, color: colors.brand600, fontWeight: '600' },
  statValue: { fontSize: fontSize['2xl'], fontWeight: '700', color: colors.gray900 },
  statLabel: { fontSize: fontSize.xs, color: colors.gray500, marginTop: 2 },
  iconBox: { width: 38, height: 38, borderRadius: radius.lg, backgroundColor: colors.yellow50, alignItems: 'center', justifyContent: 'center' },
  name: { fontSize: fontSize.base, fontWeight: '600', color: colors.gray800 },
  meta: { fontSize: fontSize.xs, color: colors.gray500, marginTop: 2 },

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
  chip: { paddingHorizontal: 10, paddingVertical: 8, borderRadius: radius.full, backgroundColor: colors.white, borderWidth: 1, borderColor: colors.gray200 },
  chipActive: { backgroundColor: colors.brand50, borderColor: colors.brand500 },
  chipText: { fontSize: fontSize.xs, color: colors.gray600, fontWeight: '600' },
  chipTextActive: { color: colors.brand700 },
});
