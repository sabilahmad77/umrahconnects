import { useLocalSearchParams, useRouter } from 'expo-router';
import { useState } from 'react';
import { KeyboardAvoidingView, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { AlertTriangle, CheckCircle2, ChevronLeft, Mail } from 'lucide-react-native';
import { apiClient, describeApiError } from '@/lib/api';
import { PrimaryButton } from '@/components/brand';
import { colors, font, fontSize, radius, spacing } from '@/lib/theme';

/**
 * `POST /auth/forgot-password`. The confirmation is the same whether or not an
 * account exists, so the screen never reveals which emails are registered. The
 * reset link in the email opens the web reset page.
 */
export default function ForgotPasswordScreen() {
  const router = useRouter();
  const params = useLocalSearchParams<{ email?: string }>();
  const [email, setEmail] = useState(typeof params.email === 'string' ? params.email : '');
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Opened from a link there is no history to go back to; fall back to the sign-in screen.
  const toSignIn = () => (router.canGoBack() ? router.back() : router.replace('/login'));

  const submit = async () => {
    setError(null);
    if (!/^\S+@\S+\.\S+$/.test(email.trim())) {
      setError('Enter the email address you sign in with.');
      return;
    }
    setBusy(true);
    try {
      await apiClient.post('/auth/forgot-password', { email: email.trim() });
      setSent(true);
    } catch (err) {
      // 503 means the server cannot send email right now; say so instead of pretending.
      setError(describeApiError(err).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <SafeAreaView style={s.container} edges={['top', 'bottom']}>
      <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={{ flex: 1 }}>
        <ScrollView contentContainerStyle={s.scroll} keyboardShouldPersistTaps="handled">
          <Pressable onPress={toSignIn} hitSlop={10} style={s.back} accessibilityRole="button" accessibilityLabel="Back">
            <ChevronLeft color={colors.gray700} size={22} />
            <Text style={s.backText}>Sign in</Text>
          </Pressable>

          <Text style={s.title}>Reset your password</Text>
          <Text style={s.sub}>Enter the email you use for Umrah Connect. We&apos;ll send a link to choose a new password.</Text>

          {sent ? (
            <View style={[s.banner, { backgroundColor: colors.green50 }]} accessibilityRole="alert">
              <CheckCircle2 color={colors.green600} size={18} />
              <Text style={[s.bannerText, { color: colors.green700 }]}>
                If an account exists for {email.trim()}, a reset link is on its way. It expires in 30 minutes. Check your spam folder if it doesn&apos;t arrive.
              </Text>
            </View>
          ) : (
            <>
              {error ? (
                <View style={[s.banner, { backgroundColor: colors.red50 }]} accessibilityRole="alert">
                  <AlertTriangle color={colors.red600} size={18} />
                  <Text style={[s.bannerText, { color: colors.red600 }]}>{error}</Text>
                </View>
              ) : null}
              <View>
                <Text style={s.label}>Email</Text>
                <View style={s.inputWrap}>
                  <Mail color={colors.gray400} size={18} />
                  <TextInput value={email} onChangeText={setEmail} autoCapitalize="none" autoCorrect={false}
                    keyboardType="email-address" autoComplete="email" placeholder="you@example.com"
                    placeholderTextColor={colors.gray400} style={s.input} accessibilityLabel="Email" onSubmitEditing={submit} />
                </View>
              </View>
              <PrimaryButton title="Send reset link" loading={busy} onPress={submit} />
            </>
          )}
          {sent ? <PrimaryButton title="Back to sign in" onPress={toSignIn} /> : null}
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const s = StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.gray50 },
  scroll: { padding: spacing.lg, gap: spacing.lg },
  back: { flexDirection: 'row', alignItems: 'center', gap: 2 },
  backText: { fontFamily: font.bodySemi, color: colors.gray700, fontSize: fontSize.sm },
  title: { fontSize: fontSize['2xl'], fontFamily: font.heading, color: colors.gray900 },
  sub: { fontSize: fontSize.sm, fontFamily: font.body, color: colors.gray500, lineHeight: 20, marginTop: -8 },
  banner: { flexDirection: 'row', gap: 8, padding: spacing.md, borderRadius: radius.lg, alignItems: 'flex-start' },
  bannerText: { flex: 1, fontSize: fontSize.sm, fontFamily: font.bodyMedium, lineHeight: 20 },
  label: { fontSize: 12, fontFamily: font.bodySemi, color: colors.gray600, marginBottom: 6 },
  inputWrap: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: spacing.md, backgroundColor: colors.white, borderRadius: radius.lg, borderWidth: 1, borderColor: colors.gray200 },
  input: { flex: 1, paddingVertical: 14, fontSize: fontSize.sm, color: colors.gray900, fontFamily: font.body },
});
