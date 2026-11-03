import { useEffect, useState } from 'react';
import {
  ActivityIndicator, Alert, RefreshControl, ScrollView, StyleSheet, Text, TextInput, View,
} from 'react-native';
import Constants from 'expo-constants';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Globe, Save, UserRound } from 'lucide-react-native';
import { apiClient, describeApiError } from '@/lib/api';
import { API_URL } from '@/lib/config';
import { canOpen, DASHBOARD_LABEL, displayName as displayNameOf } from '@/lib/pure/access';
import { ErrorState, useRefresh } from '@/components/States';
import { useAuthStore } from '@/lib/auth-store';
import { PrimaryButton } from '@/components/brand';
import { colors, font, fontSize, radius, spacing, shadow } from '@/lib/theme';

/**
 * Account (read-only, from GET /auth/me) and the public profile (GET/PUT /social/accounts/me).
 * Password, Google linking and organization settings are managed on the web.
 */
export default function SettingsScreen() {
  const profile = useAuthStore((st) => st.profile);
  const dashboard = useAuthStore((st) => st.dashboard);
  const refreshProfile = useAuthStore((st) => st.refreshProfile);
  const canSocial = canOpen(profile, 'social');
  const qc = useQueryClient();

  const account = useQuery({
    queryKey: ['social', 'account', 'me'],
    enabled: canSocial,
    queryFn: async () => (await apiClient.get('/social/accounts/me')).data?.data,
  });
  const { refreshing, onRefresh } = useRefresh({ refetch: refreshProfile }, ...(canSocial ? [account] : []));

  const [displayName, setDisplayName] = useState('');
  const [headline, setHeadline] = useState('');
  const [bio, setBio] = useState('');

  useEffect(() => {
    if (account.data) {
      setDisplayName(account.data.displayName ?? '');
      setHeadline(account.data.headline ?? '');
      setBio(account.data.bio ?? '');
    }
  }, [account.data]);

  const save = useMutation({
    mutationFn: async () =>
      (await apiClient.put('/social/accounts/me', {
        displayName: displayName.trim() || undefined,
        headline: headline.trim() || undefined,
        bio: bio.trim() || undefined,
      })).data?.data,
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['social'] });
      Alert.alert('Saved', 'Your public profile has been updated.');
    },
    onError: (e) => Alert.alert('Save failed', describeApiError(e).message),
  });

  return (
    <ScrollView
      style={{ backgroundColor: colors.gray50 }}
      contentContainerStyle={{ padding: spacing.lg, gap: spacing.lg, paddingBottom: 60 }}
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} />}
    >
      <View style={s.card}>
        <View style={s.cardHead}>
          <Globe color={colors.brand500} size={18} />
          <Text style={s.cardTitle}>Account</Text>
        </View>
        <Row label="Name" value={displayNameOf(profile) || '—'} />
        <Row label="Email" value={profile?.email ?? '—'} />
        <Row label="Email verified" value={profile?.emailVerified ? 'Yes' : 'No'} />
        <Row label="Organization" value={profile?.tenant?.name ?? '—'} />
        <Row label="Workspace" value={dashboard ? DASHBOARD_LABEL[dashboard] : '—'} />
        <Row label="Roles" value={Array.from(new Set(profile?.roles ?? [])).join(', ') || '—'} />
        <Text style={s.hint}>Change your password, link Google or manage your organization on the Umrah Connect website.</Text>
      </View>

      {canSocial ? (
        <View style={s.card}>
          <View style={s.cardHead}>
            <UserRound color={colors.brand500} size={18} />
            <Text style={s.cardTitle}>Public profile</Text>
          </View>
          {account.isLoading ? <ActivityIndicator color={colors.brand500} /> : account.isError ? (
            <ErrorState error={account.error} onRetry={() => void account.refetch()} compact />
          ) : (
            <>
              <Field label="Display name" value={displayName} onChangeText={setDisplayName} placeholder="Your name" />
              <Field label="Headline" value={headline} onChangeText={setHeadline} placeholder="e.g. Umrah operator · Makkah" />
              <Field label="Bio" value={bio} onChangeText={setBio} placeholder="Tell the community about yourself" multiline numberOfLines={3} style={{ minHeight: 80, textAlignVertical: 'top' }} />
              <PrimaryButton title="Save profile" loading={save.isPending} onPress={() => save.mutate()} left={<Save color={colors.white} size={16} />} />
            </>
          )}
        </View>
      ) : null}

      {__DEV__ ? <Text style={s.hint}>Development API: {API_URL}</Text> : null}
      <Text style={s.version}>Umrah Connect · v{Constants.expoConfig?.version ?? ''}</Text>
    </ScrollView>
  );
}

function Field({ label, ...rest }: any) {
  return (
    <View style={{ marginBottom: spacing.md }}>
      <Text style={s.label}>{label}</Text>
      <TextInput {...rest} placeholderTextColor={colors.gray400} style={[s.input, rest.style]} />
    </View>
  );
}
function Row({ label, value }: { label: string; value: string }) {
  return (
    <View style={s.row}>
      <Text style={s.rowLabel}>{label}</Text>
      <Text style={s.rowValue} numberOfLines={1}>{value}</Text>
    </View>
  );
}

const s = StyleSheet.create({
  card: { backgroundColor: colors.white, borderRadius: radius.xl, padding: spacing.lg, borderWidth: 1, borderColor: colors.gray100, ...shadow.card },
  cardHead: { flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: spacing.md },
  cardTitle: { fontSize: fontSize.base, fontFamily: font.headingSemi, color: colors.gray900 },
  label: { fontSize: 11, fontFamily: font.bodySemi, color: colors.gray600, textTransform: 'uppercase', letterSpacing: 0.5, marginBottom: 6 },
  input: { backgroundColor: colors.gray50, borderRadius: radius.lg, borderWidth: 1, borderColor: colors.gray200, paddingHorizontal: spacing.md, paddingVertical: 12, fontSize: fontSize.sm, color: colors.gray900, fontFamily: font.body },
  row: { flexDirection: 'row', justifyContent: 'space-between', paddingVertical: 8, borderBottomWidth: 1, borderBottomColor: colors.gray100 },
  rowLabel: { fontSize: fontSize.sm, color: colors.gray500, fontFamily: font.body },
  rowValue: { fontSize: fontSize.sm, color: colors.gray800, fontFamily: font.bodyMedium, maxWidth: '60%' },
  hint: { fontSize: 11, color: colors.gray400, fontFamily: font.body, marginTop: 8, lineHeight: 16 },
  version: { textAlign: 'center', fontSize: 11, color: colors.gray400, fontFamily: font.body },
});
