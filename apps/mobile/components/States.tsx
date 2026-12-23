import React, { ReactNode, useCallback, useRef, useState } from 'react';
import { StyleSheet, TouchableOpacity, View } from 'react-native';
import { AlertTriangle, Lock, RefreshCcw, WifiOff } from 'lucide-react-native';
import { describeApiError } from '@/lib/api';
import { useAuthStore } from '@/lib/auth-store';
import { canOpen, type ModuleKey } from '@/lib/pure/access';
import { colors, font, fontSize, radius, spacing } from '@/lib/theme';
import { EmptyState, Skeleton } from './UI';
import { Text } from '@/components/Type';

type QueryLike = {
  isLoading: boolean;
  isError: boolean;
  error: unknown;
  refetch: () => Promise<unknown>;
};

/** Error with retry. A 403 is a deliberate "no access" state (retrying would not help). */
export function ErrorState({ error, onRetry, compact }: { error: unknown; onRetry?: () => void; compact?: boolean }) {
  const info = describeApiError(error);
  if (info.kind === 'forbidden') return <NoAccess message={info.message} compact={compact} />;
  const Icon = info.kind === 'network' ? WifiOff : AlertTriangle;
  return (
    <View style={[s.box, compact && s.compact]} accessibilityRole="alert">
      <Icon color={colors.red500} size={compact ? 22 : 36} />
      <Text style={s.title}>{info.kind === 'network' ? 'You appear to be offline' : 'Could not load this'}</Text>
      <Text style={s.body}>{info.message}</Text>
      {onRetry ? (
        <TouchableOpacity onPress={onRetry} style={s.retry} accessibilityRole="button">
          <RefreshCcw color={colors.white} size={14} />
          <Text style={s.retryText}>Try again</Text>
        </TouchableOpacity>
      ) : null}
    </View>
  );
}

export function NoAccess({ message, compact }: { message?: string; compact?: boolean }) {
  return (
    <View style={[s.box, compact && s.compact]}>
      <Lock color={colors.gray400} size={compact ? 22 : 36} />
      <Text style={s.title}>Not available for your account</Text>
      <Text style={s.body}>
        {message ?? 'Your role does not include access to this area. Ask your organization administrator if you need it.'}
      </Text>
    </View>
  );
}

/** For FlatList `ListEmptyComponent`: loading skeleton → error/no access → empty. */
export function ListState({
  query, empty, skeletons = 3, skeletonHeight = 84,
}: {
  query: QueryLike;
  empty: { icon?: ReactNode; title: string; subtitle?: string };
  skeletons?: number;
  skeletonHeight?: number;
}) {
  if (query.isLoading) {
    return (
      <View style={{ gap: spacing.sm, marginTop: spacing.md }} accessibilityLabel="Loading">
        {Array.from({ length: skeletons }).map((_, i) => <Skeleton key={i} h={skeletonHeight} style={{ borderRadius: radius.xl }} />)}
      </View>
    );
  }
  if (query.isError) return <ErrorState error={query.error} onRetry={() => void query.refetch()} />;
  return <EmptyState icon={empty.icon} title={empty.title} subtitle={empty.subtitle} />;
}

/** Pull-to-refresh over several queries. */
export function useRefresh(...queries: { refetch: () => Promise<unknown> }[]) {
  const [refreshing, setRefreshing] = useState(false);
  const latest = useRef(queries);
  latest.current = queries;
  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    try {
      await Promise.allSettled(latest.current.map((q) => q.refetch()));
    } finally {
      setRefreshing(false);
    }
  }, []);
  return { refreshing, onRefresh };
}

/** Renders the screen only when the server profile grants the module. */
export function RequireModule({ module, children }: { module: ModuleKey; children: ReactNode }) {
  const profile = useAuthStore((st) => st.profile);
  if (!canOpen(profile, module)) {
    return (
      <View style={{ flex: 1, backgroundColor: colors.gray50, justifyContent: 'center' }}>
        <NoAccess />
      </View>
    );
  }
  return <>{children}</>;
}

/** A number from the API, or an em dash when it is unknown (never a made-up 0). */
export function num(value: unknown): string {
  return typeof value === 'number' && Number.isFinite(value) ? value.toLocaleString() : '—';
}

const s = StyleSheet.create({
  box: { alignItems: 'center', padding: spacing['2xl'], gap: spacing.sm },
  compact: { padding: spacing.md },
  title: { fontSize: fontSize.base, fontFamily: font.headingSemi, color: colors.gray800, textAlign: 'center' },
  body: { fontSize: fontSize.sm, fontFamily: font.body, color: colors.gray500, textAlign: 'center', lineHeight: 20 },
  retry: {
    flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: spacing.sm,
    backgroundColor: colors.brand500, paddingHorizontal: spacing.lg, paddingVertical: 10, borderRadius: radius.full,
  },
  retryText: { color: colors.white, fontFamily: font.bodySemi, fontSize: fontSize.sm },
});
