import { useRouter } from 'expo-router';
import { useState } from 'react';
import { Alert, Image, Pressable, StyleSheet, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Eye, EyeOff, Lock, Mail, Phone, User } from 'lucide-react-native';
import { apiClient, describeApiError } from '@/lib/api';
import { signupBody } from '@/lib/pure/account';
import { TermsCheckbox } from '@/components/TermsCheckbox';
import { useAuthStore } from '@/lib/auth-store';
import { tokensFromResponse } from '@/lib/session';
import { PrimaryButton } from '@/components/brand';
import { PRODUCT_OF } from '@/lib/pure/company';
import { testId } from '@/lib/pure/test-id';
import { colors, font, fontSize, page, radius, shadow, spacing } from '@/lib/theme';
import { FormScreen, FormScroll } from '@/components/Keyboard';
import { Text, TextInput } from '@/components/Type';

const LOGO = require('../../assets/logo-mark.png');

export default function SignupScreen() {
  const router = useRouter();
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [password, setPassword] = useState('');
  const [showPw, setShowPw] = useState(false);
  const [busy, setBusy] = useState(false);
  const [acceptedTerms, setAcceptedTerms] = useState(false);

  const submit = async () => {
    const [firstName, ...rest] = fullName.trim().split(/\s+/);
    const lastName = rest.join(' ');
    if (!firstName || !lastName || !email.trim() || !password) {
      return Alert.alert('Required', 'Enter your first and last name, email and password.');
    }
    const body = signupBody({ email, password, firstName, lastName, phone, acceptedTerms });
    if (!body) return Alert.alert('Terms', 'Accept the Terms of Service and Privacy Policy to create an account.');
    setBusy(true);
    try {
      // Creates a Traveler account in the community organization and returns a session.
      const res = await apiClient.post('/auth/register', body);
      const tokens = tokensFromResponse(res.data);
      if (!tokens) throw new Error('The sign-up response was incomplete.');
      await useAuthStore.getState().establish(tokens);
    } catch (e) {
      Alert.alert('Could not create your account', describeApiError(e).message);
    } finally { setBusy(false); }
  };

  return (
    <SafeAreaView style={s.container} edges={['top', 'bottom']}>
      <FormScreen>
        <FormScroll contentContainerStyle={s.scroll}>
          <View style={s.hero}>
            <View style={s.logoTile}><Image source={LOGO} style={{ width: 48, height: 48 }} resizeMode="contain" /></View>
            <Text style={s.brand}>Create your account</Text>
            <Text style={s.tagline}>Join the connected Umrah ecosystem</Text>
          </View>

          <View style={{ gap: spacing.md }}>
            <Field label="Full name" icon={<User color={colors.gray400} size={18} />} value={fullName} onChangeText={setFullName} placeholder="Ahmad Khan" autoCapitalize="words" autoComplete="name" textContentType="name" />
            <Field label="Email" icon={<Mail color={colors.gray400} size={18} />} value={email} onChangeText={setEmail} placeholder="you@email.com" autoCapitalize="none" autoCorrect={false} keyboardType="email-address" autoComplete="email" textContentType="emailAddress" />
            <Field label="Phone (optional)" icon={<Phone color={colors.gray400} size={18} />} value={phone} onChangeText={setPhone} placeholder="+9665xxxxxxxx (international format)" keyboardType="phone-pad" autoComplete="tel" textContentType="telephoneNumber" />
            <View>
              <Text style={s.label}>Password</Text>
              <View style={s.inputWrap}>
                <Lock color={colors.gray400} size={18} />
                <TextInput testID="signup-password" accessibilityLabel="Password" value={password} onChangeText={setPassword} secureTextEntry={!showPw} autoCapitalize="none" autoCorrect={false} autoComplete="new-password" textContentType="newPassword" placeholder="Create a password" placeholderTextColor={colors.gray400} style={s.input} />
                <Pressable onPress={() => setShowPw(v => !v)} hitSlop={10} accessibilityRole="button" accessibilityLabel={showPw ? 'Hide password' : 'Show password'}>
                  {showPw ? <EyeOff color={colors.gray400} size={18} /> : <Eye color={colors.gray400} size={18} />}
                </Pressable>
              </View>
            </View>

            <TermsCheckbox checked={acceptedTerms} onChange={setAcceptedTerms} />

            <PrimaryButton testID="signup-submit" title="Create account" loading={busy} disabled={!acceptedTerms} onPress={submit} style={{ marginTop: 4 }} />

            <View style={s.row}>
              <Text style={s.hint}>Already have an account? </Text>
              <Pressable accessibilityRole="link" onPress={() => router.replace('/(auth)/login' as any)}><Text style={s.link}>Log in</Text></Pressable>
            </View>
          </View>

          <Text style={s.copyright}>© 2026 Umrah Connect · {PRODUCT_OF}</Text>
        </FormScroll>
      </FormScreen>
    </SafeAreaView>
  );
}

function Field({ label, icon, ...rest }: any) {
  return (
    <View>
      <Text style={s.label}>{label}</Text>
      <View style={s.inputWrap}>{icon}<TextInput testID={testId('signup', label)} accessibilityLabel={label} {...rest} placeholderTextColor={colors.gray400} style={s.input} /></View>
    </View>
  );
}

const s = StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.gray50 },
  scroll: { ...page, padding: spacing.lg, gap: spacing.lg, paddingBottom: spacing['3xl'] },
  hero: { alignItems: 'center', gap: 6, marginTop: spacing.md },
  logoTile: { width: 70, height: 70, borderRadius: radius['2xl'], backgroundColor: colors.white, alignItems: 'center', justifyContent: 'center', borderWidth: 1, borderColor: colors.gray100, ...shadow.card },
  brand: { fontSize: fontSize.xl, fontFamily: font.heading, color: colors.gray900, marginTop: 8 },
  tagline: { fontSize: fontSize.xs, fontFamily: font.body, color: colors.gray500 },
  label: { fontSize: 12, fontFamily: font.bodySemi, color: colors.gray600, marginBottom: 6 },
  inputWrap: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: spacing.md, backgroundColor: colors.white, borderRadius: radius.lg, borderWidth: 1, borderColor: colors.gray200 },
  input: { flex: 1, paddingVertical: 14, fontSize: fontSize.sm, color: colors.gray900, fontFamily: font.body },
  row: { flexDirection: 'row', justifyContent: 'center', marginTop: 4 },
  hint: { fontSize: fontSize.sm, color: colors.gray500, fontFamily: font.body },
  link: { fontSize: fontSize.sm, color: colors.brand500, fontFamily: font.bodySemi },
  copyright: { textAlign: 'center', fontSize: 10, color: colors.gray400, fontFamily: font.body, marginTop: spacing.sm },
});
