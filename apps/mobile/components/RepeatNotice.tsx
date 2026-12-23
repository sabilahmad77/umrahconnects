import { useEffect, useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Text } from '@/components/Type';
import { setRepeatHandler } from '@/lib/api';
import { colors, fontSize, spacing } from '@/lib/theme';

const SHOWN_MS = 15_000;

/**
 * A strip under the current screen after something was sent again that had already been saved.
 * Without it, somebody who really wants a second, identical record would not see why only one is there.
 */
export function RepeatNotice() {
  const { bottom } = useSafeAreaInsets();
  const [shown, setShown] = useState(0);
  useEffect(() => {
    setRepeatHandler(() => setShown((n) => n + 1));
    return () => setRepeatHandler(null);
  }, []);
  useEffect(() => {
    if (!shown) return;
    const timer = setTimeout(() => setShown(0), SHOWN_MS);
    return () => clearTimeout(timer);
  }, [shown]);
  if (!shown) return null;
  return (
    <View style={[s.bar, { paddingBottom: Math.max(bottom, spacing.sm) }]} testID="repeat-notice" accessibilityRole="alert">
      <Text style={s.text}>Your earlier try had already been saved, so it was not added a second time.</Text>
      <Pressable onPress={() => setShown(0)} accessibilityRole="button" accessibilityLabel="Hide this message" hitSlop={12}>
        <Text style={s.ok}>OK</Text>
      </Pressable>
    </View>
  );
}

const s = StyleSheet.create({
  bar: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, paddingHorizontal: spacing.lg, paddingTop: spacing.sm, backgroundColor: colors.brand700 },
  text: { flex: 1, color: colors.white, fontSize: fontSize.sm, lineHeight: 18 },
  ok: { color: colors.white, fontSize: fontSize.sm, fontWeight: '700' },
});
