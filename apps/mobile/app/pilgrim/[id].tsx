import { useState } from 'react';
import { useLocalSearchParams, useRouter } from 'expo-router';
import * as WebBrowser from 'expo-web-browser';
import { Pressable, RefreshControl, ScrollView, StyleSheet, View } from 'react-native';
import { Card, Skeleton, StatusBadge } from '@/components/UI';
import { ErrorState, RequireModule, useRefresh } from '@/components/States';
import { SmallButton } from '@/components/Actions';
import { EditTravelerForm } from '@/components/ops/TravelerForms';
import { usePilgrim } from '@/hooks/use-api';
import { useAuthStore } from '@/lib/auth-store';
import { API_URL } from '@/lib/config';
import { canOpen, hasCapability } from '@/lib/pure/access';
import { resolveServerLink } from '@/lib/pure/config';
import { humanize } from '@/lib/pure/documents';
import { colors, fontSize, page, radius, spacing } from '@/lib/theme';
import { VISA_STATUS_TONE } from '../visa/[id]';
import { Text } from '@/components/Type';

const date = (v?: string | null) => (v ? new Date(v).toLocaleDateString() : '—');

export default function PilgrimRoute() {
  return <RequireModule module="pilgrims"><PilgrimDetail /></RequireModule>;
}

/**
 * A traveler record (GET /pilgrims/:id): edited here. Files for a visa are managed on its
 * application. The "documents" below are links someone recorded on the web workspace (the
 * API takes a URL, not a file), so there is nothing to upload to them from a phone.
 */
function PilgrimDetail() {
  const { id: rawId } = useLocalSearchParams<{ id: string }>();
  const id = typeof rawId === 'string' ? rawId : undefined;
  const router = useRouter();
  const profile = useAuthStore((st) => st.profile);
  const pilgrim = usePilgrim(id);
  const { refreshing, onRefresh } = useRefresh(pilgrim);
  const p = pilgrim.data;
  const visas: any[] = Array.isArray(p?.visaApplications) ? p.visaApplications : [];
  const bookings: any[] = Array.isArray(p?.bookings) ? p.bookings : [];
  const documents: any[] = Array.isArray(p?.documents) ? p.documents : [];
  const canEdit = hasCapability(profile, 'crm:pilgrim:update');
  const [editing, setEditing] = useState(false);
  const canVisas = canOpen(profile, 'compliance');
  const canBookings = canOpen(profile, 'bookings');

  return (
    <ScrollView
      keyboardShouldPersistTaps="handled"
      style={{ backgroundColor: colors.gray50 }}
      contentContainerStyle={{ ...page, padding: spacing.lg, gap: spacing.md, paddingBottom: spacing['3xl'] }}
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} />}
    >
      {pilgrim.isLoading ? <Skeleton h={180} style={{ borderRadius: radius.xl }} />
        : pilgrim.isError ? <ErrorState error={pilgrim.error} onRetry={() => void pilgrim.refetch()} />
        : p ? (
          <>
            <Card>
              <View style={s.head}>
                <Text style={[s.title, { flex: 1 }]}>{[p.firstNameEn, p.lastNameEn].filter(Boolean).join(' ') || p.firstNameAr || 'Unnamed'}</Text>
                <StatusBadge label={humanize(p.status)} />
              </View>
              <Row label="Passport" value={p.passportNumber ?? '—'} />
              <Row label="Passport expiry" value={date(p.passportExpiry)} />
              <Row label="Nationality" value={p.nationality ?? '—'} />
              <Row label="Date of birth" value={date(p.dateOfBirth)} />
              <Row label="Phone" value={p.phone ?? '—'} />
              <Row label="Email" value={p.email ?? '—'} />
              {p.familyGroup?.name ? <Row label="Family group" value={p.familyGroup.name} /> : null}
              {p.notes ? <Row label="Notes" value={p.notes} /> : null}
              {canEdit ? <View style={{ alignItems: 'flex-start', marginTop: spacing.md }}><SmallButton title="Edit" tone="quiet" onPress={() => setEditing(true)} /></View> : null}
              {editing ? <EditTravelerForm traveler={p} onClose={() => setEditing(false)} onRemoved={() => { setEditing(false); if (router.canGoBack()) router.back(); }} /> : null}
            </Card>

            <Card>
              <Text style={s.section}>Visa applications ({visas.length})</Text>
              {visas.length === 0 ? <Text style={s.meta}>No visa applications for this traveler.</Text> : visas.map((v) => (
                <Pressable key={v.id} disabled={!canVisas} onPress={() => router.push({ pathname: '/visa/[id]', params: { id: v.id } } as any)} style={s.item} accessibilityRole={canVisas ? 'button' : undefined}>
                  <View style={{ flex: 1 }}>
                    <Text style={s.value}>{humanize(v.regulatorySystem)}</Text>
                    {v.externalRef ? <Text style={s.meta}>{v.externalRef}</Text> : null}
                  </View>
                  <StatusBadge label={humanize(v.status)} tone={VISA_STATUS_TONE[v.status] ?? 'gray'} />
                </Pressable>
              ))}
            </Card>

            <Card>
              <Text style={s.section}>Bookings ({bookings.length})</Text>
              {bookings.length === 0 ? <Text style={s.meta}>No bookings for this traveler.</Text> : bookings.map((b) => (
                <Pressable key={b.id} disabled={!canBookings} onPress={() => router.push({ pathname: '/booking/[id]', params: { id: b.id } } as any)} style={s.item} accessibilityRole={canBookings ? 'button' : undefined}>
                  <View style={{ flex: 1 }}>
                    <Text style={s.value}>{b.bookingRef ?? 'Booking'}</Text>
                    <Text style={s.meta} numberOfLines={1}>{b.package?.name ?? 'No package'}</Text>
                  </View>
                  <StatusBadge label={humanize(b.status)} />
                </Pressable>
              ))}
            </Card>

            <Card>
              <Text style={s.section}>Recorded document links ({documents.length})</Text>
              {documents.length === 0 ? <Text style={s.meta}>None recorded. Files for a visa live on its application.</Text> : documents.map((d) => {
                const url = resolveServerLink(d.fileUrl, { apiUrl: API_URL, isDev: __DEV__ });
                return (
                  <Pressable key={d.id} disabled={!url} onPress={() => { if (url) void WebBrowser.openBrowserAsync(url); }} style={s.item} accessibilityRole={url ? 'link' : undefined}>
                    <View style={{ flex: 1 }}>
                      <Text style={s.value} numberOfLines={1}>{d.fileName ?? humanize(d.type)}</Text>
                      <Text style={s.meta}>{humanize(d.type)}{d.expiresAt ? ` · expires ${date(d.expiresAt)}` : ''}{url ? '' : ' · link not usable on this device'}</Text>
                    </View>
                  </Pressable>
                );
              })}
            </Card>
          </>
        ) : null}
    </ScrollView>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <View style={s.row}>
      <Text style={s.label}>{label}</Text>
      <Text style={s.value} numberOfLines={2}>{value}</Text>
    </View>
  );
}

const s = StyleSheet.create({
  head: { flexDirection: 'row', gap: spacing.md, alignItems: 'center', marginBottom: spacing.sm },
  title: { fontSize: fontSize.lg, fontWeight: '700', color: colors.gray900 },
  section: { fontSize: fontSize.base, fontWeight: '700', color: colors.gray800, marginBottom: spacing.sm },
  meta: { fontSize: fontSize.xs, color: colors.gray500, marginTop: 2 },
  row: { flexDirection: 'row', justifyContent: 'space-between', paddingVertical: 8, borderBottomWidth: 1, borderBottomColor: colors.gray100, gap: spacing.md },
  label: { fontSize: fontSize.sm, color: colors.gray500 },
  value: { fontSize: fontSize.sm, color: colors.gray800, fontWeight: '600', flexShrink: 1 },
  item: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, paddingVertical: 8, borderTopWidth: 1, borderTopColor: colors.gray100 },
});
