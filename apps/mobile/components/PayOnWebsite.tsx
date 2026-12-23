import { ActivityIndicator, Pressable, StyleSheet, View } from 'react-native';
import { ExternalLink } from 'lucide-react-native';
import { useWebHandoff } from '@/hooks/use-web-handoff';
import { WEB_URL } from '@/lib/config';
import { colors, fontSize, radius, spacing } from '@/lib/theme';
import { Text } from '@/components/Type';

/**
 * The hand-off for paying. The app takes no card details and has no payment SDK: this opens
 * the website's own page in the system browser, then re-reads the status from the server on
 * return. It says nothing about the outcome; the caller shows what the server reports.
 *
 * `url` builds the page from the validated web origin. Without one the action is hidden and
 * explained, never replaced by some other address.
 */
export function PayOnWebsite({ url, onReturn, label = 'Pay on the website' }: { url: (web: string) => string; onReturn: () => Promise<unknown>; label?: string }) {
  const { open, phase, error } = useWebHandoff(onReturn);
  if (!WEB_URL) {
    return <Text style={s.note}>Paying is not available in this version of the app. To pay, sign in on the Umrah Connect website.</Text>;
  }
  const web = WEB_URL;
  const pending = phase === 'away' || phase === 'checking';
  return (
    <View style={{ gap: spacing.sm }}>
      <Pressable onPress={() => void open(url(web))} disabled={pending} style={[s.button, pending && { opacity: 0.6 }]} accessibilityRole="link" accessibilityLabel={`${label}. Opens the Umrah Connect website in your browser.`}>
        {pending ? <ActivityIndicator color={colors.white} size="small" /> : <ExternalLink color={colors.white} size={16} />}
        <Text style={s.buttonText}>{phase === 'checking' ? 'Checking with the server…' : label}</Text>
      </Pressable>
      {phase === 'idle' ? <Text style={s.note}>Opens the website in your browser. You may need to sign in there.</Text> : null}
      {phase === 'checked' ? <Text style={s.note}>This is the latest status from the server. A payment can take a moment to appear: pull down to check again.</Text> : null}
      {phase === 'failed' ? <Text style={[s.note, { color: colors.red600 }]}>Could not get the latest status from the server. Pull down to try again.</Text> : null}
      {error ? <Text style={[s.note, { color: colors.red600 }]}>{error}</Text> : null}
    </View>
  );
}

const s = StyleSheet.create({
  button: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: spacing.sm, backgroundColor: colors.brand500, borderRadius: radius.lg, paddingVertical: 12, paddingHorizontal: spacing.lg },
  buttonText: { color: colors.white, fontWeight: '700', fontSize: fontSize.sm },
  note: { fontSize: fontSize.xs, color: colors.gray500, lineHeight: 17 },
});
