import * as WebBrowser from 'expo-web-browser';
import { useState } from 'react';
import { ScrollView, StyleSheet } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { apiClient, describeApiError } from '@/lib/api';
import { useAuthStore } from '@/lib/auth-store';
import { WEB_URL } from '@/lib/config';
import { accountDeletionWebUrl } from '@/lib/pure/account';
import { colors, font, fontSize, spacing } from '@/lib/theme';
import { TermsCheckbox } from '@/components/TermsCheckbox';
import { Text } from '@/components/Type';
import { Button } from '@/components/UI';

/**
 * Stands in for the app until somebody who joined without being asked has accepted the terms
 * (`termsRequired` in GET /auth/me). They can also sign out or delete the account.
 */
export function AcceptTerms() {
  const [accepted, setAccepted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');

  const submit = async () => {
    setBusy(true);
    setProblem('');
    try {
      await apiClient.post('/auth/accept-terms', { acceptTerms: true });
      await useAuthStore.getState().refreshProfile();
    } catch (e) {
      setProblem(describeApiError(e).message);
    } finally { setBusy(false); }
  };

  return (
    <SafeAreaView style={s.screen}>
      <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={s.content}>
        <Text style={s.title} accessibilityRole="header">Before you continue</Text>
        <Text style={s.body}>
          Your account was created without asking you to accept our Terms of Service and Privacy Policy. Please read them and accept them to use Umrah Connect.
        </Text>
        <TermsCheckbox checked={accepted} onChange={setAccepted} />
        {problem ? <Text style={s.problem} accessibilityRole="alert">{problem}</Text> : null}
        <Button title="Continue" onPress={submit} loading={busy} disabled={!accepted} />
        <Button title="Sign out" variant="secondary" disabled={busy} onPress={() => void useAuthStore.getState().signOut()} />
        <Text style={s.body}>
          If you do not accept, you can{' '}
          <Text style={s.link} accessibilityRole="link" onPress={() => void WebBrowser.openBrowserAsync(accountDeletionWebUrl(WEB_URL)).catch(() => undefined)}>
            delete your account
          </Text>.
        </Text>
      </ScrollView>
    </SafeAreaView>
  );
}

const s = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.white },
  content: { flexGrow: 1, justifyContent: 'center', padding: spacing.xl, gap: spacing.lg },
  title: { fontFamily: font.heading, fontSize: fontSize.xl, color: colors.gray900 },
  body: { fontFamily: font.body, fontSize: fontSize.sm, color: colors.gray700, lineHeight: 20 },
  problem: { fontFamily: font.body, fontSize: fontSize.sm, color: colors.red600, lineHeight: 20 },
  link: { fontFamily: font.bodySemi, fontSize: fontSize.sm, color: colors.brand500 },
});
