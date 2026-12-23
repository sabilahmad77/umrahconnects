import { useRouter } from 'expo-router';
import { useEffect, useState } from 'react';
import { ActivityIndicator, Image, Pressable, StyleSheet, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { AlertTriangle, Eye, EyeOff, Info, Lock, Mail } from 'lucide-react-native';
import { useLogin } from '@/hooks/use-api';
import { describeApiError } from '@/lib/api';
import { useAuthStore } from '@/lib/auth-store';
import { API_URL } from '@/lib/config';
import { fetchGoogleAvailability, GOOGLE_HIDDEN, signInWithGoogle } from '@/lib/google';
import { GOOGLE_TERMS_MESSAGE, googleButtonDisabled, type GoogleAvailability } from '@/lib/pure/google-callback';
import { signInErrorMessage } from '@/lib/pure/sign-in';
import { PrimaryButton } from '@/components/brand';
import { PRODUCT_OF } from '@/lib/pure/company';
import { TermsCheckbox } from '@/components/TermsCheckbox';
import { colors, font, fontSize, page, radius, shadow, spacing } from '@/lib/theme';
import { FormScreen, FormScroll } from '@/components/Keyboard';
import { Text, TextInput } from '@/components/Type';

const LOGO = require('../../assets/logo-mark.png');

type Workspace = { id: string; name: string; slug: string };

function workspacesFrom(details: unknown): Workspace[] {
  const tenants = (details as { tenants?: unknown } | null)?.tenants;
  if (!Array.isArray(tenants)) return [];
  return tenants
    .filter((t): t is Workspace => !!t && typeof t.id === 'string' && typeof t.name === 'string')
    .map((t) => ({ id: t.id, name: t.name, slug: String(t.slug ?? '') }));
}

export default function LoginScreen() {
  const router = useRouter();
  const login = useLogin();
  const notice = useAuthStore((s) => s.notice);
  const clearNotice = useAuthStore((s) => s.clearNotice);
  const establish = useAuthStore((s) => s.establish);

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPw, setShowPw] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [workspaces, setWorkspaces] = useState<Workspace[]>([]);
  const [google, setGoogle] = useState<GoogleAvailability | null>(null);
  const [googleBusy, setGoogleBusy] = useState(false);
  // Google can create a new account, so the terms box comes first and every start sends
  // acceptTerms=true; the API ignores it for existing accounts.
  const [googleTerms, setGoogleTerms] = useState(false);

  useEffect(() => {
    let alive = true;
    fetchGoogleAvailability().then((g) => { if (alive) setGoogle(g); });
    return () => { alive = false; };
  }, []);

  const submit = async (tenantId?: string, typedPassword = password) => {
    setError(null);
    clearNotice();
    if (!email.trim() || !typedPassword) {
      setError('Enter your email and password.');
      return;
    }
    try {
      await login.mutateAsync({ email: email.trim(), password: typedPassword, tenantId });
      // The root navigator switches to the signed-in screens; the dashboard comes from GET /auth/me.
    } catch (err) {
      const info = describeApiError(err);
      if (info.code === 'TENANT_REQUIRED') {
        const list = workspacesFrom(info.details);
        if (list.length) {
          setWorkspaces(list);
          return;
        }
      }
      setError(signInErrorMessage(info));
    }
  };

  const continueWithGoogle = async () => {
    setError(null);
    clearNotice();
    setGoogleBusy(true);
    try {
      const result = await signInWithGoogle(googleTerms);
      // Fallback: the API still says the terms are missing (for example, an older API build).
      if (result.kind === 'terms-required') { setGoogleTerms(false); setError(GOOGLE_TERMS_MESSAGE); }
      if (result.kind === 'failed') setError(result.message);
      if (result.kind === 'session') await establish(result.tokens);
    } catch (err) {
      setError(describeApiError(err).message);
    } finally {
      setGoogleBusy(false);
    }
  };

  // Only offered when the server says it is configured; unknown (server unreachable) is not offered either.
  const googleDisabled = googleButtonDisabled(google, googleTerms);
  const googleStub = google?.kind === 'available' && google.stub;

  return (
    <SafeAreaView style={s.container} edges={['top', 'bottom']}>
      <FormScreen>
        <FormScroll contentContainerStyle={s.scroll}>
          <View style={s.hero}>
            <View style={s.logoTile}><Image source={LOGO} style={{ width: 54, height: 54 }} resizeMode="contain" /></View>
            <Text style={s.brand}>Umrah Connect</Text>
            <Text style={s.tagline}>Connected journeys</Text>
          </View>

          <View style={{ gap: 4, marginBottom: spacing.sm }}>
            <Text style={s.welcome}>Welcome back</Text>
            <Text style={s.welcomeSub}>Sign in to continue your Umrah journey.</Text>
          </View>

          {notice ? (
            <View style={[s.banner, s.bannerInfo]} accessibilityRole="alert">
              <Info color={colors.blue600} size={16} />
              <Text style={[s.bannerText, { color: colors.blue700 }]}>{notice}</Text>
            </View>
          ) : null}
          {error ? (
            <View style={[s.banner, s.bannerError]} accessibilityRole="alert">
              <AlertTriangle color={colors.red600} size={16} />
              <Text style={[s.bannerText, { color: colors.red600 }]}>{error}</Text>
            </View>
          ) : null}

          {workspaces.length > 0 ? (
            <View style={{ gap: spacing.sm }}>
              <Text style={s.label}>This email belongs to more than one workspace. Choose one:</Text>
              {workspaces.map((w) => (
                <Pressable key={w.id} style={s.workspace} onPress={() => submit(w.id)} disabled={login.isPending} accessibilityRole="button">
                  <Text style={s.workspaceName}>{w.name}</Text>
                  {w.slug ? <Text style={s.workspaceSlug}>{w.slug}</Text> : null}
                </Pressable>
              ))}
              {login.isPending ? <ActivityIndicator color={colors.brand500} /> : null}
              <Pressable accessibilityRole="button" onPress={() => setWorkspaces([])}><Text style={s.forgot}>Use a different email</Text></Pressable>
            </View>
          ) : (
            <View style={{ gap: spacing.md }}>
              <View>
                <Text style={s.label}>Email</Text>
                <View style={s.inputWrap}>
                  <Mail color={colors.gray400} size={18} />
                  <TextInput testID="login-email" value={email} onChangeText={setEmail} autoCapitalize="none" autoCorrect={false}
                    keyboardType="email-address" textContentType="username" autoComplete="email"
                    placeholder="you@example.com" placeholderTextColor={colors.gray400} style={s.input}
                    accessibilityLabel="Email" />
                </View>
              </View>
              <View>
                <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
                  <Text style={s.label}>Password</Text>
                  <Pressable accessibilityRole="link" onPress={() => router.push({ pathname: '/(auth)/forgot-password', params: { email: email.trim() } } as any)}>
                    <Text style={s.forgot}>Forgot password?</Text>
                  </Pressable>
                </View>
                <View style={s.inputWrap}>
                  <Lock color={colors.gray400} size={18} />
                  <TextInput testID="login-password" value={password} onChangeText={setPassword} secureTextEntry={!showPw}
                    textContentType="password" autoComplete="password" returnKeyType="go"
                    // The field's own text: on a slow phone Return can arrive before the last letters are in state.
                    onSubmitEditing={(e) => submit(undefined, e.nativeEvent.text)}
                    placeholder="Your password" placeholderTextColor={colors.gray400} style={s.input}
                    accessibilityLabel="Password" />
                  <Pressable accessibilityRole="button" onPress={() => setShowPw((v) => !v)} hitSlop={10} accessibilityLabel={showPw ? 'Hide password' : 'Show password'}>
                    {showPw ? <EyeOff color={colors.gray400} size={18} /> : <Eye color={colors.gray400} size={18} />}
                  </Pressable>
                </View>
              </View>

              <PrimaryButton testID="login-submit" title="Log In" loading={login.isPending} onPress={() => submit()} style={{ marginTop: 4 }} />

              {GOOGLE_HIDDEN ? (
                <Text style={s.hint}>Joined with Google? Tap “Forgot password?” to set a password by email, then log in with your email and that password.</Text>
              ) : (
                <>
                  {google?.kind === 'available' ? <TermsCheckbox checked={googleTerms} onChange={setGoogleTerms} /> : null}
                  <Pressable
                    style={[s.google, (googleDisabled || googleBusy) && { opacity: 0.55 }]}
                    onPress={continueWithGoogle}
                    disabled={googleDisabled || googleBusy}
                    accessibilityRole="button"
                  >
                    {googleBusy ? <ActivityIndicator color={colors.gray600} /> : <View style={s.gMark}><Text style={s.gG}>G</Text></View>}
                    <Text style={s.googleTxt}>{googleStub ? 'Continue with Google (local test stub)' : 'Continue with Google'}</Text>
                  </Pressable>
                  {google?.kind === 'disabled' ? <Text style={s.hint}>Google sign-in isn&apos;t available on this server.</Text> : null}
                  {google?.kind === 'web-only' ? <Text style={s.hint}>Google sign-in isn&apos;t available in the app yet. Use your email and password here, or sign in with Google on the website.</Text> : null}
                  {google?.kind === 'unknown' ? <Text style={s.hint}>Couldn&apos;t check whether Google sign-in is available. Check your connection.</Text> : null}
                  {googleStub ? <Text style={s.hint}>This server uses a local stand-in for Google. It is not a real Google login.</Text> : null}
                </>
              )}

              <View style={s.signupRow}>
                <Text style={s.signupHint}>Don&apos;t have an account? </Text>
                <Pressable accessibilityRole="link" onPress={() => router.push('/(auth)/signup' as any)}><Text style={s.signupLink}>Sign up</Text></Pressable>
              </View>
            </View>
          )}

          <Text style={s.copyright}>© 2026 Umrah Connect · {PRODUCT_OF}</Text>
          {__DEV__ ? <Text style={s.devServer}>Development server: {API_URL}</Text> : null}
        </FormScroll>
      </FormScreen>
    </SafeAreaView>
  );
}

const s = StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.gray50 },
  scroll: { ...page, padding: spacing.lg, gap: spacing.lg, paddingBottom: spacing['3xl'] },
  hero: { alignItems: 'center', gap: 6, marginTop: spacing.md },
  logoTile: { width: 78, height: 78, borderRadius: radius['2xl'], backgroundColor: colors.white, alignItems: 'center', justifyContent: 'center', borderWidth: 1, borderColor: colors.gray100, ...shadow.card },
  brand: { fontSize: fontSize['2xl'], fontFamily: font.heading, color: colors.brand500, marginTop: 8 },
  tagline: { fontSize: fontSize.xs, fontFamily: font.body, color: colors.gray500 },

  welcome: { fontSize: fontSize['2xl'], fontFamily: font.heading, color: colors.gray900 },
  welcomeSub: { fontSize: fontSize.sm, fontFamily: font.body, color: colors.gray500 },

  banner: { flexDirection: 'row', gap: 8, alignItems: 'flex-start', padding: spacing.md, borderRadius: radius.lg, borderWidth: 1 },
  bannerInfo: { backgroundColor: colors.blue50, borderColor: colors.blue50 },
  bannerError: { backgroundColor: colors.red50, borderColor: colors.red50 },
  bannerText: { flex: 1, fontSize: fontSize.sm, fontFamily: font.bodyMedium, lineHeight: 19 },

  label: { fontSize: 12, fontFamily: font.bodySemi, color: colors.gray600, marginBottom: 6 },
  forgot: { fontSize: 12, fontFamily: font.bodySemi, color: colors.gold700 },
  inputWrap: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: spacing.md, backgroundColor: colors.white, borderRadius: radius.lg, borderWidth: 1, borderColor: colors.gray200 },
  input: { flex: 1, paddingVertical: 14, fontSize: fontSize.sm, color: colors.gray900, fontFamily: font.body },

  workspace: { backgroundColor: colors.white, borderRadius: radius.lg, borderWidth: 1, borderColor: colors.gray200, padding: spacing.md },
  workspaceName: { fontSize: fontSize.base, fontFamily: font.bodySemi, color: colors.gray900 },
  workspaceSlug: { fontSize: 12, fontFamily: font.body, color: colors.gray500, marginTop: 2 },

  google: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 10, backgroundColor: colors.white, paddingVertical: 13, borderRadius: radius.lg, borderWidth: 1, borderColor: colors.gray200 },
  gMark: { width: 20, height: 20, borderRadius: 10, backgroundColor: colors.gray100, alignItems: 'center', justifyContent: 'center' },
  gG: { fontFamily: font.heading, color: '#4285F4', fontSize: 13 },
  googleTxt: { fontSize: fontSize.sm, fontFamily: font.bodySemi, color: colors.gray700 },
  hint: { fontSize: 12, fontFamily: font.body, color: colors.gray500, textAlign: 'center', marginTop: -6 },

  signupRow: { flexDirection: 'row', justifyContent: 'center', marginTop: 4 },
  signupHint: { fontSize: fontSize.sm, color: colors.gray500, fontFamily: font.body },
  signupLink: { fontSize: fontSize.sm, color: colors.brand500, fontFamily: font.bodySemi },

  copyright: { textAlign: 'center', fontSize: 10, color: colors.gray400, fontFamily: font.body, marginTop: spacing.sm },
  devServer: { textAlign: 'center', fontSize: 10, color: colors.gray400, fontFamily: font.body },
});
