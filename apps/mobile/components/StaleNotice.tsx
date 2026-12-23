import { useCallback, useSyncExternalStore } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, View } from 'react-native';
import { type Query, useIsFetching, useQueryClient } from '@tanstack/react-query';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Text } from '@/components/Type';
import { colors, fontSize, spacing } from '@/lib/theme';

/** On screen, holding earlier data, and its last refresh failed. */
const isStale = (q: Query) => q.isActive() && q.state.data !== undefined && q.state.status === 'error';

/**
 * A strip under the current screen when a refresh failed but older data is still showing. The
 * screens show their own error when there is nothing to show; without this an old balance or
 * status would look current.
 */
export function StaleNotice() {
  const qc = useQueryClient();
  const { bottom } = useSafeAreaInsets();
  const subscribe = useCallback((notify: () => void) => qc.getQueryCache().subscribe(notify), [qc]);
  const read = () => qc.getQueryCache().getAll().some(isStale);
  const stale = useSyncExternalStore(subscribe, read, read);
  const fetching = useIsFetching({ predicate: isStale }) > 0;
  if (!stale) return null;
  return (
    <View style={[s.bar, { paddingBottom: Math.max(bottom, spacing.sm) }]} accessibilityRole="alert">
      <Text style={s.text}>Could not refresh. Showing what was loaded earlier.</Text>
      {fetching ? <ActivityIndicator color={colors.white} /> : (
        <Pressable onPress={() => void qc.refetchQueries({ predicate: isStale })} accessibilityRole="button" hitSlop={12}>
          <Text style={s.retry}>Try again</Text>
        </Pressable>
      )}
    </View>
  );
}

const s = StyleSheet.create({
  bar: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, paddingHorizontal: spacing.lg, paddingTop: spacing.sm, backgroundColor: colors.gray800 },
  text: { flex: 1, color: colors.white, fontSize: fontSize.sm, lineHeight: 18 },
  retry: { color: colors.white, fontSize: fontSize.sm, fontWeight: '700', textDecorationLine: 'underline' },
});
