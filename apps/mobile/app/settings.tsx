import { useEffect, useState } from 'react';
import { ActivityIndicator, Alert, Linking, Pressable, RefreshControl, StyleSheet, View } from 'react-native';
import Constants from 'expo-constants';
import * as WebBrowser from 'expo-web-browser';
import type { AxiosError } from 'axios';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Ban, Building2, ExternalLink, Globe, Save, Trash2, UserRound } from 'lucide-react-native';
import { useBlocks, useUnblockUser } from '@/hooks/use-api';
import { blockedUsers } from '@/lib/pure/moderation';
import { apiClient, describeApiError } from '@/lib/api';
import { API_URL, WEB_URL } from '@/lib/config';
import {
  accountDeletionWebUrl, deletionBody, deletionOutcome, GOOGLE_REAUTH_UNAVAILABLE_MESSAGE, legalPages, PASSWORD_REQUIRED_MESSAGE, WRONG_GOOGLE_ACCOUNT_MESSAGE,
} from '@/lib/pure/account';
import { fetchGoogleAvailability, signInWithGoogle } from '@/lib/google';
import { canOpen, DASHBOARD_LABEL, displayName as displayNameOf } from '@/lib/pure/access';
import { ErrorState, useRefresh } from '@/components/States';
import { useAuthStore } from '@/lib/auth-store';
import { COMPANY, PRODUCT_OF } from '@/lib/pure/company';
import { PreferencesCard, SecurityCard } from '@/components/AccountSettings';
import { PrimaryButton } from '@/components/brand';
import { humanize } from '@/lib/pure/documents';
import { testId } from '@/lib/pure/test-id';
import { colors, font, fontSize, page, radius, shadow, spacing } from '@/lib/theme';
import { FormScreen, FormScroll } from '@/components/Keyboard';
import { Text, TextInput } from '@/components/Type';

/**
 * Account, security, notifications and the public profile (GET/PUT /social/accounts/me).
 * Google linking and organization settings are managed on the web.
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
  const [city, setCity] = useState('');
  const [bio, setBio] = useState('');

  useEffect(() => {
    if (account.data) {
      setDisplayName(account.data.displayName ?? '');
      setHeadline(account.data.headline ?? '');
      setCity(account.data.city ?? '');
      setBio(account.data.bio ?? '');
    }
  }, [account.data]);

  const save = useMutation({
    mutationFn: async () =>
      (await apiClient.put('/social/accounts/me', {
        displayName: displayName.trim() || undefined,
        // Sent even when empty, so a headline, city or bio can be removed.
        headline: headline.trim(),
        city: city.trim(),
        bio: bio.trim(),
      })).data?.data,
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['social'] });
      Alert.alert('Saved', 'Your public profile has been updated.');
    },
    onError: (e) => Alert.alert('Save failed', describeApiError(e).message),
  });

  return (
    <FormScreen>
      <FormScroll
        style={{ backgroundColor: colors.gray50 }}
        contentContainerStyle={{ ...page, padding: spacing.lg, gap: spacing.lg, paddingBottom: 60 }}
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
          <Row label="Roles" value={Array.from(new Set(profile?.roles ?? [])).map(humanize).join(', ') || '—'} />
          <Text style={s.hint}>Link Google or manage your organization on the Umrah Connect website.</Text>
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
                <Field label="Display name" value={displayName} onChangeText={setDisplayName} placeholder="Your name" maxLength={100} />
                <Field label="Headline" value={headline} onChangeText={setHeadline} placeholder="e.g. Umrah guide" maxLength={200} />
                <Field label="City" value={city} onChangeText={setCity} placeholder="e.g. Doha" maxLength={100} />
                <Field label="Bio" value={bio} onChangeText={setBio} placeholder="Tell the community about yourself" multiline maxLength={2000} numberOfLines={3} style={{ minHeight: 80, textAlignVertical: 'top' }} />
                <PrimaryButton testID="save-profile" title="Save profile" loading={save.isPending} onPress={() => save.mutate()} left={<Save color={colors.white} size={16} />} />
              </>
            )}
          </View>
        ) : null}

        <SecurityCard />
        <PreferencesCard />

        {canSocial ? <BlockedUsersCard /> : null}

        <DeleteAccountCard />

        <AboutCard />

        {__DEV__ ? <Text style={s.hint}>Development API: {API_URL}</Text> : null}
        <Text style={s.version}>Umrah Connect · v{Constants.expoConfig?.version ?? ''}</Text>
      </FormScroll>
    </FormScreen>
  );
}

/** Who makes the app, with the terms, privacy policy and contact address. */
function AboutCard() {
  const legal = legalPages(WEB_URL);
  const links = [
    { label: 'Terms of Service', open: () => WebBrowser.openBrowserAsync(legal.terms) },
    { label: 'Privacy Policy', open: () => WebBrowser.openBrowserAsync(legal.privacy) },
    { label: COMPANY.email, open: () => Linking.openURL(`mailto:${COMPANY.email}`) },
  ];
  return (
    <View style={s.card}>
      <View style={s.cardHead}>
        <Building2 color={colors.brand500} size={18} />
        <Text style={s.cardTitle}>About Umrah Connect</Text>
      </View>
      <Text style={s.body}>{PRODUCT_OF}</Text>
      <Text style={s.hint}>{COMPANY.address}</Text>
      {links.map((l) => (
        <Pressable key={l.label} onPress={() => void l.open().catch(() => undefined)} style={s.webLink} accessibilityRole="link">
          <ExternalLink color={colors.brand600} size={14} />
          <Text style={s.link}>{l.label}</Text>
        </Pressable>
      ))}
    </View>
  );
}

/** People you blocked (`GET /social/blocks`), each with Unblock (`DELETE /social/blocks/:userId`). */
function BlockedUsersCard() {
  const blocks = useBlocks();
  const unblock = useUnblockUser();
  const rows = blockedUsers(blocks.data);

  const confirm = (userId: string, name: string) => Alert.alert(
    `Unblock ${name}?`,
    'You will see their posts again, and you can message each other.',
    [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Unblock', onPress: () => unblock.mutate(userId, { onError: (e) => Alert.alert('Could not unblock', describeApiError(e).message) }) },
    ],
  );

  return (
    <View style={s.card}>
      <View style={s.cardHead}>
        <Ban color={colors.brand500} size={18} />
        <Text style={s.cardTitle}>Blocked people</Text>
      </View>
      {blocks.isLoading ? <ActivityIndicator color={colors.brand500} /> : blocks.isError ? (
        <ErrorState error={blocks.error} onRetry={() => void blocks.refetch()} compact />
      ) : rows.length === 0 ? (
        <Text style={s.body}>You haven&apos;t blocked anyone.</Text>
      ) : rows.map((r) => (
        <View key={r.userId} style={s.row}>
          <Text style={s.rowValue} numberOfLines={1}>{r.name}</Text>
          <Pressable testID="unblock" onPress={() => confirm(r.userId, r.name)} disabled={unblock.isPending} hitSlop={8} accessibilityRole="button" accessibilityLabel={`Unblock ${r.name}`}>
            <Text style={s.link}>Unblock</Text>
          </Pressable>
        </View>
      ))}
    </View>
  );
}

/** Deletion also removes stored files and payment-provider records before it answers. */
const DELETION_TIMEOUT_MS = 60_000;

/**
 * Deletes the account (`DELETE /auth/me` with the password). Only the server's 2xx ends the
 * session here; the sign-out then clears SecureStore and returns to sign-in.
 */
function DeleteAccountCard() {
  const signOut = useAuthStore((st) => st.signOut);
  const reauthenticate = useAuthStore((st) => st.reauthenticate);
  const refreshProfile = useAuthStore((st) => st.refreshProfile);
  // Google-only accounts have no password: they send `{}` and may be asked to sign in again.
  const hasPassword = useAuthStore((st) => st.profile?.hasPassword !== false);
  const [open, setOpen] = useState(false);
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [needsReauth, setNeedsReauth] = useState(false);
  const webPage = accountDeletionWebUrl(WEB_URL);

  /**
   * REAUTH_REQUIRED: a fresh Google sign-in to this same account, then the deletion is retried.
   * Google lets the person pick any account, so another one must never be the one deleted.
   */
  const confirmWithGoogle = async () => {
    setBusy(true);
    setMessage(null);
    try {
      const google = await fetchGoogleAvailability();
      if (google.kind !== 'available') {
        setMessage(google.kind === 'unknown' ? 'Could not reach the Umrah Connect server. Check your connection and try again.' : GOOGLE_REAUTH_UNAVAILABLE_MESSAGE);
        setBusy(false);
        return;
      }
      const result = await signInWithGoogle();
      if (result.kind === 'session') {
        if (await reauthenticate(result.tokens)) {
          setNeedsReauth(false);
          await submit();
          return;
        }
        setMessage(WRONG_GOOGLE_ACCOUNT_MESSAGE);
      }
      // A Google account Umrah Connect does not know is not this one either.
      if (result.kind === 'terms-required') setMessage(WRONG_GOOGLE_ACCOUNT_MESSAGE);
      if (result.kind === 'failed') setMessage(result.message);
    } catch (e) {
      setMessage(describeApiError(e).message);
    }
    setBusy(false);
  };

  const submit = async () => {
    const body = deletionBody(password, hasPassword);
    if (!body) { setMessage(PASSWORD_REQUIRED_MESSAGE); return; }
    setBusy(true);
    setMessage(null);
    let status: number | undefined;
    let code: string | undefined;
    let failure: unknown = null;
    try {
      status = (await apiClient.delete('/auth/me', { data: body, timeout: DELETION_TIMEOUT_MS })).status;
    } catch (e) {
      failure = e;
      const res = (e as AxiosError<{ error?: { code?: string } }>)?.response;
      status = res?.status;
      code = res?.data?.error?.code;
    }
    const outcome = deletionOutcome(status, code);
    if (outcome.kind === 'deleted') {
      setPassword('');
      await signOut('Your account has been deleted.');
      return;
    }
    // The profile was out of date: re-read it so the password box appears.
    if (outcome.kind === 'password-required') await refreshProfile().catch(() => undefined);
    setBusy(false);
    setNeedsReauth(outcome.kind === 'reauth-required');
    setMessage(outcome.kind === 'failed' ? describeApiError(failure).message : outcome.message);
  };

  const confirm = () => Alert.alert(
    'Delete your account?',
    'Your Umrah Connect account and profile are deleted. This cannot be undone.',
    [{ text: 'Cancel', style: 'cancel' }, { text: 'Delete account', style: 'destructive', onPress: () => void submit() }],
  );

  return (
    <View style={s.card}>
      <View style={s.cardHead}>
        <Trash2 color={colors.red600} size={18} />
        <Text style={s.cardTitle}>Delete account</Text>
      </View>
      {!open ? (
        <Pressable testID="delete-account-open" onPress={() => setOpen(true)} style={s.dangerOutline} accessibilityRole="button">
          <Text style={s.dangerOutlineText}>Delete my account</Text>
        </Pressable>
      ) : (
        <>
          {hasPassword ? (
            <>
              <Text style={s.body}>Enter your password to permanently delete your account. You will be signed out on this device.</Text>
              <Field label="Password" value={password} onChangeText={setPassword} secureTextEntry autoCapitalize="none" autoCorrect={false}
                textContentType="password" placeholder="Your password" accessibilityLabel="Password to confirm deletion" />
            </>
          ) : (
            <Text style={s.body}>You sign in with Google, so no password is needed. If you last signed in a while ago, we will ask you to sign in with Google again. You will be signed out on this device.</Text>
          )}
          {message ? <Text style={s.error} accessibilityRole="alert">{message}</Text> : null}
          {needsReauth ? (
            <Pressable onPress={() => void confirmWithGoogle()} disabled={busy} style={[s.dangerOutline, busy && { opacity: 0.6 }]} accessibilityRole="button">
              {busy ? <ActivityIndicator color={colors.red600} /> : <Text style={s.dangerOutlineText}>Sign in with Google again and delete</Text>}
            </Pressable>
          ) : (
            <Pressable testID="delete-account-confirm" onPress={confirm} disabled={busy} style={[s.danger, busy && { opacity: 0.6 }]} accessibilityRole="button">
              {busy ? <ActivityIndicator color={colors.white} /> : <Text style={s.dangerText}>Delete account permanently</Text>}
            </Pressable>
          )}
          <Pressable onPress={() => { setOpen(false); setPassword(''); setMessage(null); setNeedsReauth(false); }} disabled={busy} style={{ alignSelf: 'center', padding: spacing.sm }} accessibilityRole="button">
            <Text style={s.link}>Cancel</Text>
          </Pressable>
        </>
      )}
      <Pressable onPress={() => void WebBrowser.openBrowserAsync(webPage).catch(() => undefined)} style={s.webLink} accessibilityRole="link">
        <ExternalLink color={colors.brand600} size={14} />
        <Text style={s.link}>Delete your account on the website instead</Text>
      </Pressable>
      <Text style={s.hint}>{webPage}</Text>
    </View>
  );
}

function Field({ label, ...rest }: any) {
  return (
    <View style={{ marginBottom: spacing.md }}>
      <Text style={s.label}>{label}</Text>
      <TextInput testID={testId('field', label)} accessibilityLabel={label} {...rest} placeholderTextColor={colors.gray400} style={[s.input, rest.style]} />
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
  body: { fontSize: fontSize.sm, color: colors.gray700, fontFamily: font.body, lineHeight: 20, marginBottom: spacing.md },
  error: { fontSize: fontSize.sm, color: colors.red600, fontFamily: font.bodyMedium, marginBottom: spacing.md, lineHeight: 20 },
  danger: { backgroundColor: colors.red600, borderRadius: radius.lg, paddingVertical: 14, alignItems: 'center' },
  dangerText: { color: colors.white, fontFamily: font.bodySemi, fontSize: fontSize.sm },
  dangerOutline: { borderWidth: 1, borderColor: colors.red600, borderRadius: radius.lg, paddingVertical: 12, alignItems: 'center' },
  dangerOutlineText: { color: colors.red600, fontFamily: font.bodySemi, fontSize: fontSize.sm },
  webLink: { flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: spacing.md },
  link: { fontSize: fontSize.sm, color: colors.brand600, fontFamily: font.bodySemi },
});
