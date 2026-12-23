import * as WebBrowser from 'expo-web-browser';
import { Pressable, StyleSheet, View } from 'react-native';
import { Check } from 'lucide-react-native';
import { WEB_URL } from '@/lib/config';
import { legalPages } from '@/lib/pure/account';
import { colors, font, fontSize } from '@/lib/theme';
import { Text } from '@/components/Type';

/** "I accept the Terms of Service and the Privacy Policy", used by sign-up and by Google sign-up. */
export function TermsCheckbox({ checked, onChange }: { checked: boolean; onChange: (next: boolean) => void }) {
  const legal = legalPages(WEB_URL);
  const openPage = (url: string) => void WebBrowser.openBrowserAsync(url).catch(() => undefined);
  return (
    <View style={s.terms}>
      <Pressable testID="accept-terms" onPress={() => onChange(!checked)} hitSlop={8} style={[s.box, checked && s.boxOn]}
        accessibilityRole="checkbox" accessibilityState={{ checked }} accessibilityLabel="I accept the Terms of Service and Privacy Policy">
        {checked ? <Check color={colors.white} size={14} /> : null}
      </Pressable>
      <Text style={s.termsText}>
        I accept the <Text style={s.link} onPress={() => openPage(legal.terms)} accessibilityRole="link">Terms of Service</Text> and the{' '}
        <Text style={s.link} onPress={() => openPage(legal.privacy)} accessibilityRole="link">Privacy Policy</Text>.
      </Text>
    </View>
  );
}

const s = StyleSheet.create({
  link: { fontSize: fontSize.sm, color: colors.brand500, fontFamily: font.bodySemi },
  terms: { flexDirection: 'row', alignItems: 'flex-start', gap: 10 },
  box: { width: 22, height: 22, borderRadius: 6, borderWidth: 1.5, borderColor: colors.gray300, backgroundColor: colors.white, alignItems: 'center', justifyContent: 'center', marginTop: 1 },
  boxOn: { backgroundColor: colors.brand500, borderColor: colors.brand500 },
  termsText: { flex: 1, fontSize: fontSize.sm, color: colors.gray600, fontFamily: font.body, lineHeight: 20 },
});
