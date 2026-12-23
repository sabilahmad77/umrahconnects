import { type ReactNode, useState } from 'react';
import { ActivityIndicator, RefreshControl, StyleSheet, View } from 'react-native';
import { useRouter } from 'expo-router';
import { alertFailure, confirmAction, SectionHead, SmallButton } from '@/components/Actions';
import { FormScroll } from '@/components/Keyboard';
import { SearchField, useDebounced } from '@/components/ListControls';
import { ErrorState, RequireModule, useRefresh } from '@/components/States';
import { Text } from '@/components/Type';
import { Card } from '@/components/UI';
import { useApiAction, useApiGet, useDiscoverPeople, useOpenConversation } from '@/hooks/use-api';
import { showDay } from '@/lib/pure/dates';
import { searchParam } from '@/lib/pure/lists';
import { colors, font, fontSize, page, spacing } from '@/lib/theme';

interface Contact { connectionId: string; displayName?: string | null; email?: string | null; message?: string | null; otherUserId?: string; recipientId?: string; since?: string | null; createdAt?: string }
interface Found { id: string; userId: string; displayName?: string | null; city?: string | null; connection?: { status?: string; direction?: string } }

export default function ConnectionsRoute() {
  return <RequireModule module="social"><ConnectionsScreen /></RequireModule>;
}

/** The people someone is connected with, requests both ways, and finding new people. */
function ConnectionsScreen() {
  const router = useRouter();
  const incoming = useApiGet<{ items?: Contact[] }>('/connections/pending');
  const accepted = useApiGet<{ items?: Contact[] }>('/connections');
  const sent = useApiGet<{ items?: Contact[] }>('/connections/outgoing');
  const [search, setSearch] = useState('');
  const query = searchParam(useDebounced(search));
  const people = useDiscoverPeople({ search: query, limit: query ? 20 : 6 });
  const act = useApiAction('get', 'social', 'connections');
  const conversation = useOpenConversation();
  const { refreshing, onRefresh } = useRefresh(incoming, accepted, sent, people);
  const busy = act.isPending || conversation.isPending;

  const run = (method: 'post' | 'delete', path: string, failed: string, body?: unknown) => act.mutate({ method, path, body }, { onError: alertFailure(failed) });
  const message = (userId: string) => conversation.mutate(userId, {
    onSuccess: (conv) => { if (conv?.id) router.push({ pathname: '/messages', params: { c: conv.id } }); },
    onError: alertFailure('Could not open the conversation'),
  });
  const found: Found[] = Array.isArray(people.data) ? people.data : [];

  return (
    <FormScroll
      style={{ backgroundColor: colors.gray50 }}
      contentContainerStyle={{ ...page, padding: spacing.lg, gap: spacing.md, paddingBottom: 60 }}
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} />}
    >
      <Section title="Requests for you" query={incoming} empty="No requests waiting for you.">
        {(incoming.data?.items ?? []).map((c) => (
          <Person key={c.connectionId} name={c.displayName} meta={c.message ? `“${c.message}”` : c.email}>
            <SmallButton title="Decline" label={`Decline ${c.displayName ?? 'request'}`} tone="quiet" disabled={busy} onPress={() => run('post', `/connections/${c.connectionId}/reject`, 'Could not decline')} />
            <SmallButton title="Accept" label={`Accept ${c.displayName ?? 'request'}`} disabled={busy} onPress={() => run('post', `/connections/${c.connectionId}/accept`, 'Could not accept')} />
          </Person>
        ))}
      </Section>

      <Section title="My connections" query={accepted} empty="No connections yet. Find people below and send a request.">
        {(accepted.data?.items ?? []).map((c) => (
          <Person key={c.connectionId} name={c.displayName} meta={c.email ?? (c.since ? `Connected ${showDay(c.since)}` : null)}>
            <SmallButton title="Remove" label={`Remove ${c.displayName ?? 'connection'}`} tone="quiet" disabled={busy || !c.otherUserId}
              onPress={() => confirmAction(`Remove ${c.displayName ?? 'this connection'}?`, 'You can send a new request later.', 'Remove', () => run('delete', `/connections/with/${c.otherUserId}`, 'Could not remove'))} />
            <SmallButton title="Message" label={`Message ${c.displayName ?? 'connection'}`} disabled={busy || !c.otherUserId} onPress={() => message(c.otherUserId!)} />
          </Person>
        ))}
      </Section>

      <Section title="Requests you sent" query={sent} empty="No requests waiting for an answer.">
        {(sent.data?.items ?? []).map((c) => (
          <Person key={c.connectionId} name={c.displayName} meta={c.createdAt ? `Sent ${showDay(c.createdAt)}` : null}>
            <SmallButton title="Withdraw" label={`Withdraw request to ${c.displayName ?? 'member'}`} tone="quiet" disabled={busy || !c.recipientId} onPress={() => run('delete', `/connections/with/${c.recipientId}`, 'Could not withdraw')} />
          </Person>
        ))}
      </Section>

      <SectionHead title="Find people" />
      <SearchField value={search} onChangeText={setSearch} placeholder="Search by name or city" />
      <Section query={people} empty={query ? 'No one matches your search.' : 'No one to suggest yet.'}>
        {found.map((p) => (
          <Person key={p.id} name={p.displayName} meta={p.city}>
            {p.connection?.status === 'ACCEPTED' ? <Text style={s.meta}>Connected</Text>
              : p.connection?.status === 'PENDING' ? <Text style={s.meta}>{p.connection.direction === 'OUTGOING' ? 'Request sent' : 'Asked you'}</Text>
              : p.connection?.status === 'UNAVAILABLE' ? null
              : <SmallButton title="Connect" label={`Connect with ${p.displayName ?? 'member'}`} disabled={busy} onPress={() => run('post', '/connections/request', 'Could not send the request', { targetUserId: p.userId })} />}
          </Person>
        ))}
      </Section>
    </FormScroll>
  );
}

function Section({ title, query, empty, children }: {
  title?: string; empty: string; children: ReactNode[];
  query: { isLoading: boolean; isError: boolean; error: unknown; refetch: () => Promise<unknown> };
}) {
  return (
    <View style={{ gap: spacing.sm }}>
      {title ? <SectionHead title={title} /> : null}
      {query.isLoading ? <ActivityIndicator color={colors.brand500} />
        : query.isError && children.length === 0 ? <ErrorState error={query.error} onRetry={() => void query.refetch()} compact />
        : children.length === 0 ? <Text style={s.meta}>{empty}</Text> : children}
    </View>
  );
}

function Person({ name, meta, children }: { name?: string | null; meta?: string | null; children?: ReactNode }) {
  const shown = name || 'Member';
  return (
    <Card style={{ gap: spacing.sm }}>
      <View style={s.row}>
        <View style={s.avatar}><Text style={s.avatarText}>{shown.trim().charAt(0).toUpperCase()}</Text></View>
        <View style={{ flex: 1 }}>
          <Text style={s.name}>{shown}</Text>
          {meta ? <Text style={s.meta} numberOfLines={3}>{meta}</Text> : null}
        </View>
      </View>
      <View style={s.actions}>{children}</View>
    </Card>
  );
}

const s = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  avatar: { width: 38, height: 38, borderRadius: 19, backgroundColor: colors.brand500, alignItems: 'center', justifyContent: 'center' },
  avatarText: { color: colors.white, fontFamily: font.heading, fontSize: fontSize.sm },
  name: { fontSize: fontSize.sm, fontFamily: font.headingSemi, color: colors.gray900 },
  meta: { fontSize: fontSize.xs, color: colors.gray500, marginTop: 1 },
  actions: { flexDirection: 'row', justifyContent: 'flex-end', gap: spacing.sm },
});
