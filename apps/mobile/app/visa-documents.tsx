import { useMemo, useState } from 'react';
import { useRouter } from 'expo-router';
import { Alert, FlatList, Pressable, RefreshControl, StyleSheet, View } from 'react-native';
import { FolderOpen } from 'lucide-react-native';
import { Card, StatusBadge } from '@/components/UI';
import { ErrorState, ListState, num, RequireModule, useRefresh } from '@/components/States';
import { FilterChips, SearchField } from '@/components/ListControls';
import { DOCUMENT_TONE } from '@/components/VisaDocuments';
import { useAllVisaDocuments, useVisaDocumentStats } from '@/hooks/use-api';
import { openVisaDocument } from '@/lib/documents';
import { documentMatches, humanize, VISA_DOCUMENT_STATUSES } from '@/lib/pure/documents';
import { colors, fontSize, page, spacing } from '@/lib/theme';
import { Text } from '@/components/Type';

export default function VisaDocumentsRoute() {
  return <RequireModule module="compliance"><DocumentRegister /></RequireModule>;
}

/** Every document across the organization's visa applications (GET /compliance/visas/documents). */
function DocumentRegister() {
  const router = useRouter();
  const [status, setStatus] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [opening, setOpening] = useState<string | null>(null);
  const docs = useAllVisaDocuments(status ?? undefined);
  const stats = useVisaDocumentStats();
  const { refreshing, onRefresh } = useRefresh(docs, stats);
  const items = useMemo(() => (docs.data ?? []).filter((d) => documentMatches(d, search)), [docs.data, search]);

  const open = async (docId: string) => {
    setOpening(docId);
    const problem = await openVisaDocument(docId);
    setOpening(null);
    if (problem) Alert.alert('Could not open this file', problem);
  };

  return (
    <FlatList
      style={{ backgroundColor: colors.gray50 }}
      contentContainerStyle={{ ...page, padding: spacing.lg, gap: spacing.sm, paddingBottom: spacing['3xl'] }}
      data={items}
      keyExtractor={(d) => d.id}
      keyboardShouldPersistTaps="handled"
      ListHeaderComponent={
        <View style={{ gap: spacing.md, marginBottom: spacing.xs }}>
          {stats.isError ? <ErrorState error={stats.error} onRetry={() => void stats.refetch()} compact /> : (
            <View style={{ flexDirection: 'row', gap: spacing.sm }}>
              <Stat label="Verified" value={stats.data?.byStatus?.VERIFIED} />
              <Stat label="Received" value={stats.data?.byStatus?.RECEIVED} />
              <Stat label="Missing" value={stats.data?.byStatus?.MISSING} />
              <Stat label="Expired" value={stats.data?.expired} />
            </View>
          )}
          {stats.data?.expiringSoon ? <Text style={s.meta}>{num(stats.data.expiringSoon)} expiring within 30 days.</Text> : null}
          <SearchField value={search} onChangeText={setSearch} placeholder="Search name, type or applicant…" />
          <FilterChips options={VISA_DOCUMENT_STATUSES} value={status} onChange={setStatus} />
        </View>
      }
      renderItem={({ item }) => {
        const shown = item.effectiveStatus ?? item.status;
        return (
          <Card>
            <Pressable
              onPress={() => router.push({ pathname: '/visa/[id]', params: { id: item.applicationId } } as any)}
              accessibilityRole="button" accessibilityLabel={`Open the application for ${item.name}`}
            >
              <View style={s.head}>
                <View style={{ flex: 1 }}>
                  <Text style={s.name} numberOfLines={2}>{item.name}</Text>
                  <Text style={s.meta} numberOfLines={1}>
                    {humanize(item.type)} · {item.application?.applicantName ?? item.application?.applicationNumber ?? 'Application'}
                  </Text>
                  {item.expiresAt ? <Text style={[s.meta, item.isExpired && { color: colors.red600 }]}>{item.isExpired ? 'Expired' : 'Expires'} {new Date(item.expiresAt).toLocaleDateString()}</Text> : null}
                </View>
                <StatusBadge label={humanize(shown)} tone={DOCUMENT_TONE[shown] ?? 'gray'} />
              </View>
            </Pressable>
            {item.url ? (
              <Pressable onPress={() => void open(item.id)} disabled={!!opening} style={s.open} accessibilityRole="button" accessibilityLabel={`Open ${item.name}`} hitSlop={6}>
                <Text style={s.openText}>{opening === item.id ? 'Opening…' : 'Open file'}</Text>
              </Pressable>
            ) : null}
          </Card>
        );
      }}
      ListEmptyComponent={
        <ListState query={docs} skeletons={4} empty={{
          icon: <FolderOpen color={colors.gray300} size={40} />,
          title: search || status ? 'No matching documents' : 'No documents yet',
          subtitle: search || status ? undefined : 'Documents are added on a visa application.',
        }} />
      }
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} />}
    />
  );
}

function Stat({ label, value }: { label: string; value: unknown }) {
  return (
    <Card style={{ flex: 1, alignItems: 'center', padding: spacing.md }}>
      <Text style={s.statValue}>{num(value)}</Text>
      <Text style={s.statLabel}>{label}</Text>
    </Card>
  );
}

const s = StyleSheet.create({
  head: { flexDirection: 'row', gap: spacing.md, alignItems: 'flex-start' },
  name: { fontSize: fontSize.base, fontWeight: '600', color: colors.gray800 },
  meta: { fontSize: fontSize.xs, color: colors.gray500, marginTop: 2 },
  statValue: { fontSize: fontSize.xl, fontWeight: '700', color: colors.gray900 },
  statLabel: { fontSize: 11, color: colors.gray500, marginTop: 2 },
  open: { marginTop: spacing.sm, alignSelf: 'flex-start' },
  openText: { fontSize: fontSize.sm, color: colors.brand600, fontWeight: '600' },
});
