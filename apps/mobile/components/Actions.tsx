import { type ReactNode, useEffect, useRef } from 'react';
import { ActivityIndicator, Alert, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { Text } from '@/components/Type';
import { describeApiError } from '@/lib/api';
import { testId } from '@/lib/pure/test-id';
import { colors, font, fontSize, radius, spacing } from '@/lib/theme';

/** A small pill button for a row or card. `label` is what a screen reader says when the title alone is unclear. */
export function SmallButton({ title, label, onPress, disabled, busy, tone = 'primary', testID }: {
  title: string; label?: string; testID?: string; onPress: () => void; disabled?: boolean; busy?: boolean; tone?: 'primary' | 'quiet' | 'danger';
}) {
  const color = tone === 'primary' ? colors.white : tone === 'danger' ? colors.red600 : colors.gray700;
  return (
    <Pressable
      testID={testID ?? testId('button', title)} onPress={onPress} disabled={disabled || busy} hitSlop={4}
      style={[s.button, tone !== 'primary' && s.quiet, (disabled || busy) && { opacity: 0.6 }]}
      accessibilityRole="button" accessibilityLabel={label ?? title} accessibilityState={{ disabled: !!(disabled || busy), busy: !!busy }}
    >
      {busy ? <ActivityIndicator size="small" color={color} /> : <Text style={[s.buttonText, { color }]}>{title}</Text>}
    </Pressable>
  );
}

/** One row of a details card. */
export function DetailRow({ label, value }: { label: string; value?: string | number | null }) {
  return (
    <View style={s.row}>
      <Text style={s.rowLabel}>{label}</Text>
      <Text style={s.rowValue}>{value === null || value === undefined || value === '' ? '—' : String(value)}</Text>
    </View>
  );
}

/** Sections of one screen, scrolling sideways when they do not fit. */
export function TabChips<T extends string>({ tabs, value, onChange }: { tabs: readonly { key: T; label: string }[]; value: T; onChange: (key: T) => void }) {
  const bar = useRef<ScrollView>(null);
  const left = useRef<Partial<Record<T, number>>>({});
  // The chosen tab moves near the start, so the ones after it come into view on a narrow screen.
  useEffect(() => { bar.current?.scrollTo({ x: Math.max(0, (left.current[value] ?? 0) - 80), animated: true }); }, [value]);
  return (
    <ScrollView ref={bar} horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6 }} keyboardShouldPersistTaps="handled">
      {tabs.map((tab) => (
        <Pressable key={tab.key} onLayout={(e) => { left.current[tab.key] = e.nativeEvent.layout.x; }} testID={testId('tab', tab.key)} onPress={() => onChange(tab.key)} style={[s.tab, tab.key === value && s.tabOn]} accessibilityRole="tab" accessibilityState={{ selected: tab.key === value }}>
          <Text style={[s.tabText, tab.key === value && { color: colors.white }]}>{tab.label}</Text>
        </Pressable>
      ))}
    </ScrollView>
  );
}

/** Shows why a request failed, in the server's words. */
export const alertFailure = (title: string) => (error: unknown) => Alert.alert(title, describeApiError(error).message);

/** Asks before something that cannot be taken back. */
export function confirmAction(title: string, body: string | undefined, cta: string, onConfirm: () => void) {
  Alert.alert(title, body, [
    { text: 'Cancel', style: 'cancel' },
    { text: cta, style: 'destructive', onPress: onConfirm },
  ]);
}

export function SectionHead({ title, children }: { title: string; children?: ReactNode }) {
  return <View style={s.head}><Text style={s.headText}>{title}</Text>{children}</View>;
}

const s = StyleSheet.create({
  button: { minWidth: 72, alignItems: 'center', justifyContent: 'center', paddingHorizontal: spacing.lg, paddingVertical: 8, borderRadius: radius.full, borderWidth: 1, borderColor: colors.brand500, backgroundColor: colors.brand500 },
  quiet: { backgroundColor: colors.white, borderColor: colors.gray200 },
  buttonText: { fontSize: fontSize.xs, fontFamily: font.bodySemi },
  row: { flexDirection: 'row', justifyContent: 'space-between', gap: spacing.md, paddingVertical: 8, borderBottomWidth: 1, borderBottomColor: colors.gray100 },
  rowLabel: { fontSize: fontSize.sm, color: colors.gray500 },
  rowValue: { fontSize: fontSize.sm, color: colors.gray800, fontFamily: font.bodySemi, flexShrink: 1, textAlign: 'right' },
  tab: { paddingHorizontal: spacing.md, paddingVertical: 8, borderRadius: radius.full, borderWidth: 1, borderColor: colors.gray200, backgroundColor: colors.white },
  tabOn: { backgroundColor: colors.brand500, borderColor: colors.brand500 },
  tabText: { fontSize: fontSize.xs, color: colors.gray600, fontFamily: font.bodySemi },
  head: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: spacing.md },
  headText: { flex: 1, fontSize: fontSize.base, fontFamily: font.headingSemi, color: colors.gray900 },
});
