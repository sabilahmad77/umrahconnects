import { useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { Search } from 'lucide-react-native';
import { SmallButton } from '@/components/Actions';
import { Card } from '@/components/UI';
import { humanize } from '@/lib/pure/documents';
import { testId } from '@/lib/pure/test-id';
import { colors, fontSize, radius, spacing } from '@/lib/theme';
import { Text, TextInput } from '@/components/Type';

/** The value after typing has paused, so a search does not call the API on every keystroke. */
export function useDebounced<T>(value: T, ms = 350): T {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setSettled(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return settled;
}

export function SearchField({ value, onChangeText, placeholder, testID = 'search' }: { value: string; onChangeText: (v: string) => void; placeholder: string; testID?: string }) {
  return (
    <View style={s.search}>
      <Search color={colors.gray400} size={16} />
      <TextInput
        testID={testID} value={value} onChangeText={onChangeText} placeholder={placeholder} placeholderTextColor={colors.gray400}
        style={s.searchInput} autoCapitalize="none" autoCorrect={false} returnKeyType="search" clearButtonMode="while-editing"
        accessibilityLabel={placeholder}
      />
    </View>
  );
}

/** One choice from a short list; `null` is the "all" chip. */
export function FilterChips({ options, value, onChange, allLabel = 'All' }: { options: readonly string[]; value: string | null; onChange: (v: string | null) => void; allLabel?: string }) {
  const chips: (string | null)[] = [null, ...options];
  return (
    <ScrollView horizontal keyboardShouldPersistTaps="handled" showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6 }}>
      {chips.map((option) => {
        const active = option === value;
        return (
          <Pressable key={option ?? 'all'} testID={testId('filter', option ?? 'all')} onPress={() => onChange(option)} style={[s.chip, active && s.chipActive]} accessibilityRole="button" accessibilityState={{ selected: active }}>
            <Text style={[s.chipText, active && s.chipTextActive]}>{option ? humanize(option) : allLabel}</Text>
          </Pressable>
        );
      })}
    </ScrollView>
  );
}

/** Below a paged list: says how much of the list is showing, and loads the rest. */
export function PagedFooter({ loaded, total, hasMore, loading, failed, onMore }: { loaded: number; total?: number; hasMore: boolean; loading: boolean; failed?: boolean; onMore: () => void }) {
  if (loaded === 0) return null;
  return (
    <View style={s.footer}>
      {typeof total === 'number' ? <Text style={s.footerText}>Showing {loaded.toLocaleString()} of {total.toLocaleString()}</Text> : null}
      {failed ? <Text style={[s.footerText, { color: colors.red600 }]}>Could not load more.</Text> : null}
      {hasMore ? (
        <Pressable onPress={onMore} disabled={loading} style={s.more} accessibilityRole="button">
          {loading ? <ActivityIndicator color={colors.brand600} size="small" /> : <Text style={s.moreText}>{failed ? 'Try again' : 'Load more'}</Text>}
        </Pressable>
      ) : null}
    </View>
  );
}

const s = StyleSheet.create({
  search: {
    flexDirection: 'row', alignItems: 'center', gap: spacing.sm,
    backgroundColor: colors.white, borderRadius: radius.xl,
    paddingHorizontal: spacing.md, paddingVertical: spacing.sm,
    borderWidth: 1, borderColor: colors.gray100,
  },
  searchInput: { flex: 1, fontSize: fontSize.sm, color: colors.gray900, paddingVertical: spacing.sm },
  chip: { paddingHorizontal: spacing.md, paddingVertical: 6, borderRadius: radius.full, borderWidth: 1, borderColor: colors.gray200, backgroundColor: colors.white },
  chipActive: { backgroundColor: colors.brand500, borderColor: colors.brand500 },
  chipText: { fontSize: 11, color: colors.gray600, fontWeight: '600' },
  chipTextActive: { color: colors.white },
  footer: { alignItems: 'center', gap: spacing.sm, paddingVertical: spacing.lg },
  footerText: { fontSize: fontSize.xs, color: colors.gray500 },
  more: { paddingHorizontal: spacing.lg, paddingVertical: 8, borderRadius: radius.full, borderWidth: 1, borderColor: colors.gray200, backgroundColor: colors.white, minWidth: 110, alignItems: 'center' },
  moreText: { fontSize: fontSize.sm, color: colors.brand600, fontWeight: '600' },
});

/** Says that a list opened from a reminder is not the whole list, and leads back to it. */
export function ExpiringNotice({ text, onShowAll }: { text: string; onShowAll: () => void }) {
  return (
    <Card style={{ gap: spacing.sm }}>
      <Text style={{ fontSize: fontSize.sm, color: colors.gray800 }}>{text}</Text>
      <View style={{ alignItems: 'flex-start' }}><SmallButton title="Show all" onPress={onShowAll} /></View>
    </Card>
  );
}
