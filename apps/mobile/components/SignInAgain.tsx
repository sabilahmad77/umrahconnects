import { useState } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';
import { useQueryClient } from '@tanstack/react-query';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { apiClient, describeApiError } from '@/lib/api';
import { useAuthStore } from '@/lib/auth-store';
import { GOOGLE_HIDDEN, signInWithGoogle } from '@/lib/google';
import { signInErrorMessage } from '@/lib/pure/sign-in';
import { tokensFromResponse, type Tokens } from '@/lib/session';
import { colors, font, fontSize, page, radius, spacing } from '@/lib/theme';
import { Text, TextInput } from '@/components/Type';
import { Button } from '@/components/UI';

/**
 * Covers the screen when the session ended while the app was in use. Whatever was open stays
 * underneath, so a half-filled form is still there after signing in again as the same person.
 * It is drawn over the app and inside every sheet, because nothing outside a sheet can cover it.
 */
export function SignInAgain() {
  const expired = useAuthStore((st) => st.expired);
  return expired ? <Cover /> : null;
}

function Cover() {
  const qc = useQueryClient();
  const insets = useSafeAreaInsets();
  const profile = useAuthStore((st) => st.profile);
  const signOut = useAuthStore((st) => st.signOut);
  const reauthenticate = useAuthStore((st) => st.reauthenticate);
  const refreshProfile = useAuthStore((st) => st.refreshProfile);
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const usesPassword = profile?.hasPassword !== false;

  const proceed = async (tokens: Tokens | null) => {
    if (!tokens) return setError('The sign-in response was incomplete. Please try again.');
    if (!(await reauthenticate(tokens))) return setError('That is a different account. Sign in with the one you were using, or sign out.');
    // What this person may do can have changed; everything on screen failed to load meanwhile.
    void refreshProfile().catch(() => undefined);
    void qc.invalidateQueries();
  };
  const run = async (signIn: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await signIn();
    } catch (e) {
      setError(signInErrorMessage(describeApiError(e)));
    } finally {
      setBusy(false);
    }
  };
  const withPassword = () => run(async () => {
    if (!password) return setError('Enter your password.');
    const res = await apiClient.post('/auth/login', { email: profile?.email, password, ...(profile?.tenantId ? { tenantId: profile.tenantId } : {}) });
    await proceed(tokensFromResponse(res.data));
  });
  const withGoogle = () => run(async () => {
    const result = await signInWithGoogle();
    if (result.kind === 'session') await proceed(result.tokens);
    if (result.kind === 'terms-required') setError('That is a different account. Sign in with the one you were using, or sign out.');
    if (result.kind === 'failed') setError(result.message);
  });

  return (
    <View style={s.cover} testID="sign-in-again" accessibilityViewIsModal>
      <ScrollView automaticallyAdjustKeyboardInsets keyboardShouldPersistTaps="handled" contentContainerStyle={[page, s.content, { paddingTop: insets.top + spacing.xl }]}>
        <Text style={s.title} accessibilityRole="header">Sign in again</Text>
        <Text style={s.body} accessibilityRole="alert">Your session has ended. What you were doing is still open: sign in to continue.</Text>
        <Text style={s.email}>{profile?.email}</Text>
        {usesPassword ? (
          <TextInput testID="again-password" accessibilityLabel="Password" value={password} onChangeText={setPassword} secureTextEntry autoCapitalize="none" autoCorrect={false}
            textContentType="password" autoComplete="password" placeholder="Password" placeholderTextColor={colors.gray400} style={s.input} onSubmitEditing={() => void withPassword()} />
        ) : null}
        {error ? <Text style={s.error} testID="again-error" accessibilityRole="alert">{error}</Text> : null}
        {usesPassword ? <Button title="Sign in" loading={busy} onPress={() => void withPassword()} />
          : GOOGLE_HIDDEN ? <Text style={s.body}>You sign in with Google, which is not available here. Sign out, then choose a password with “Forgot password”.</Text>
          : <Button title="Sign in with Google" loading={busy} onPress={() => void withGoogle()} />}
        <Button title="Sign out" variant="secondary" disabled={busy} onPress={() => void signOut()} />
        <Text style={s.hint}>Signing out closes what was open. Anything not saved is lost.</Text>
      </ScrollView>
    </View>
  );
}

const s = StyleSheet.create({
  cover: { ...StyleSheet.absoluteFillObject, backgroundColor: colors.white, zIndex: 10, elevation: 10 },
  content: { flexGrow: 1, padding: spacing.xl, gap: spacing.lg },
  title: { fontFamily: font.heading, fontSize: fontSize.xl, color: colors.gray900 },
  body: { fontSize: fontSize.sm, color: colors.gray700, lineHeight: 20 },
  email: { fontSize: fontSize.base, fontWeight: '700', color: colors.gray900 },
  input: { backgroundColor: colors.white, borderRadius: radius.lg, borderWidth: 1, borderColor: colors.gray200, paddingHorizontal: spacing.md, paddingVertical: 12, fontSize: fontSize.base, color: colors.gray900 },
  error: { backgroundColor: colors.red50, color: colors.red600, borderRadius: radius.lg, padding: spacing.md, fontSize: fontSize.sm, lineHeight: 20 },
  hint: { fontSize: fontSize.xs, color: colors.gray500, lineHeight: 17, textAlign: 'center' },
});
