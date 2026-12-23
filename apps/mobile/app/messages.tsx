import { useEffect, useRef, useState } from 'react';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { ActivityIndicator, Alert, BackHandler, FlatList, Modal, Pressable, RefreshControl, ScrollView, StyleSheet, View } from 'react-native';
import { MessageSquare, MoreHorizontal, Plus, Send, X } from 'lucide-react-native';
import { GreenHeader } from '@/components/brand';
import { ErrorState, ListState, RequireModule, useRefresh } from '@/components/States';
import { ModerationSheet, type ModerationTarget } from '@/components/Moderation';
import {
  useConversations, useDiscoverPeople, useMessages, useOpenConversation, useSendMessage,
} from '@/hooks/use-api';
import { describeApiError } from '@/lib/api';
import { BLOCKED_MESSAGE, conversationName, isBlockedError } from '@/lib/pure/moderation';
import { colors, font, fontSize, page, radius, shadow, spacing } from '@/lib/theme';
import { ChatScreen, useBarInset } from '@/components/Keyboard';
import { SearchField, useDebounced } from '@/components/ListControls';
import { searchParam } from '@/lib/pure/lists';
import { Text, TextInput } from '@/components/Type';

const initial = (n?: string) => (n ?? 'C').trim().slice(0, 2).toUpperCase();

export default function MessagesRoute() {
  return <RequireModule module="messages"><MessagesScreen /></RequireModule>;
}

function MessagesScreen() {
  const router = useRouter();
  const convs = useConversations();
  const { refreshing, onRefresh } = useRefresh(convs);
  // Each conversation is a pushed screen, so the Android back button and the iOS swipe return to the list.
  const { c } = useLocalSearchParams<{ c?: string }>();
  const activeId = typeof c === 'string' && c ? c : null;
  const openConversation = (id: string) => router.push({ pathname: '/messages', params: { c: id } });
  const [composeOpen, setComposeOpen] = useState(false);
  const items: any[] = convs.data?.items ?? [];

  if (activeId) {
    const conv = items.find((c) => c.id === activeId);
    return <Thread conversationId={activeId} title={conversationName(conv)} other={conv?.other} onBack={() => (router.canGoBack() ? router.back() : router.replace('/messages'))} />;
  }

  return (
    <View style={{ flex: 1, backgroundColor: colors.gray50 }}>
      <GreenHeader
        title="Messages"
        onBack={router.canGoBack() ? () => router.back() : undefined}
        right={<Pressable testID="new-message" onPress={() => setComposeOpen(true)} hitSlop={8} accessibilityRole="button" accessibilityLabel="New message"><Plus color={colors.white} size={22} /></Pressable>}
      />
      <FlatList
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{ ...page, padding: spacing.lg, gap: spacing.sm, paddingBottom: 120 }}
        data={items}
        keyExtractor={(c) => c.id}
        renderItem={({ item }) => (
          <Pressable testID="conversation-row" style={s.row} onPress={() => openConversation(item.id)} accessibilityRole="button" accessibilityLabel={`Conversation with ${conversationName(item)}${item.unreadCount > 0 ? `, ${item.unreadCount} unread` : ''}${item.latest?.body ? `. ${item.latest.body}` : ''}`}>
            <View style={s.avatar}><Text style={s.avatarTxt}>{initial(conversationName(item))}</Text></View>
            <View style={{ flex: 1 }}>
              <Text style={s.name} numberOfLines={1}>{conversationName(item)}</Text>
              <Text style={s.meta} numberOfLines={1}>
                {item.latest?.body ?? (item.lastMessageAt ? new Date(item.lastMessageAt).toLocaleString() : 'No messages yet')}
              </Text>
            </View>
            {item.unreadCount > 0 && <View style={s.unread}><Text style={s.unreadTxt}>{item.unreadCount}</Text></View>}
          </Pressable>
        )}
        ListEmptyComponent={
          <ListState query={convs} skeletonHeight={64}
            empty={{ icon: <MessageSquare color={colors.gray300} size={40} />, title: 'No conversations', subtitle: 'Tap + to start a direct message.' }} />
        }
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} />}
      />
      {composeOpen && (
        <NewMessage onClose={() => setComposeOpen(false)} onOpened={(id) => { setComposeOpen(false); openConversation(id); }} />
      )}
    </View>
  );
}

function Thread({ conversationId, title, other, onBack }: {
  conversationId: string; title: string; other?: { userId?: string; displayName?: string } | null; onBack: () => void;
}) {
  const msgs = useMessages(conversationId);
  const send = useSendMessage();
  const barInset = useBarInset();
  const [text, setText] = useState('');
  const [modTarget, setModTarget] = useState<ModerationTarget | null>(null);
  const listRef = useRef<FlatList>(null);
  const items: any[] = (Array.isArray(msgs.data) ? msgs.data : msgs.data?.items) ?? [];

  useEffect(() => { setTimeout(() => listRef.current?.scrollToEnd({ animated: true }), 300); }, [items.length]);

  // A conversation is not its own route, so Android's Back would leave Messages instead of closing it.
  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => { onBack(); return true; });
    return () => sub.remove();
  }, [onBack]);

  const submit = async () => {
    if (!text.trim()) return;
    try { await send.mutateAsync({ conversationId, body: text.trim() }); setText(''); }
    catch (e) {
      const err = describeApiError(e);
      // 403 BLOCKED: one of the two people has blocked the other.
      Alert.alert('Send failed', isBlockedError(err.status, err.code) ? BLOCKED_MESSAGE : err.message);
    }
  };

  return (
    <ChatScreen>
      <GreenHeader
        title={title}
        onBack={onBack}
        right={other?.userId ? (
          <Pressable testID="conversation-options" onPress={() => setModTarget({ type: 'user', id: other.userId!, name: other.displayName, item: other })} hitSlop={8}
            accessibilityRole="button" accessibilityLabel={`Report or block ${other.displayName ?? 'this person'}`}>
            <MoreHorizontal color={colors.white} size={22} />
          </Pressable>
        ) : undefined}
      />
      <FlatList
        ref={listRef}
        style={{ flex: 1 }}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{ ...page, padding: spacing.lg, gap: spacing.sm }}
        data={items}
        keyExtractor={(m, i) => String(m.id ?? i)}
        renderItem={({ item }) => {
          // The server marks the caller's own messages (sender is a social account, not the user id).
          const mine = item.isMine === true;
          return (
            <View style={[s.bubbleWrap, mine && { alignItems: 'flex-end' }]}>
              <View style={[s.bubble, mine ? s.bubbleMine : s.bubbleTheirs]}>
                <Text style={[s.bubbleTxt, mine && { color: colors.white }]}>{item.body ?? item.content}</Text>
              </View>
              <View style={s.bubbleFoot}>
                <Text style={s.bubbleTime}>{item.createdAt ? new Date(item.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : ''}</Text>
                {mine || !item.id ? null : (
                  <Pressable testID="message-report" onPress={() => setModTarget({ type: 'message', id: String(item.id), name: item.sender?.displayName, item })} hitSlop={10}
                    accessibilityRole="button" accessibilityLabel="Report this message">
                    <Text style={s.report}>Report</Text>
                  </Pressable>
                )}
              </View>
            </View>
          );
        }}
        ListEmptyComponent={msgs.isLoading ? <ActivityIndicator color={colors.brand500} /> : msgs.isError ? <ErrorState error={msgs.error} onRetry={() => void msgs.refetch()} compact /> : (
          <Text style={{ textAlign: 'center', color: colors.gray400, fontFamily: font.body, marginTop: 30 }}>No messages yet — say salaam 👋</Text>
        )}
      />
      <View style={[s.composer, { paddingBottom: spacing.sm + barInset }]}>
        <TextInput
          testID="message-text" value={text} onChangeText={setText}
          accessibilityLabel="Message" placeholder="Type a message…" placeholderTextColor={colors.gray400} style={s.input}
        />
        <Pressable testID="message-send" onPress={submit} disabled={send.isPending || !text.trim()} style={s.sendBtn} accessibilityRole="button" accessibilityLabel="Send message" accessibilityState={{ disabled: send.isPending || !text.trim(), busy: send.isPending }}>
          {send.isPending ? <ActivityIndicator color={colors.white} size="small" /> : <Send color={colors.white} size={18} />}
        </Pressable>
      </View>
      <ModerationSheet target={modTarget} onClose={() => setModTarget(null)} />
    </ChatScreen>
  );
}

function NewMessage({ onClose, onOpened }: { onClose: () => void; onOpened: (id: string) => void }) {
  const [search, setSearch] = useState('');
  const people = useDiscoverPeople({ search: searchParam(useDebounced(search)), limit: 30 });
  const open = useOpenConversation();
  const [modTarget, setModTarget] = useState<ModerationTarget | null>(null);
  const items: any[] = people.data?.items ?? people.data ?? [];

  const start = async (p: any) => {
    try {
      const conv = await open.mutateAsync(p.userId ?? p.id);
      if (conv?.id) onOpened(conv.id);
    } catch (e) {
      Alert.alert('Could not open conversation', describeApiError(e).message);
    }
  };

  return (
    <Modal visible transparent animationType="fade" onRequestClose={onClose}>
      <View style={s.modalBackdrop}>
        <View style={s.modalCard}>
          <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: spacing.md }}>
            <Text style={s.modalTitle}>New message</Text>
            <Pressable testID="sheet-close" onPress={onClose} accessibilityRole="button" accessibilityLabel="Close" hitSlop={8}><X color={colors.gray500} size={20} /></Pressable>
          </View>
          <View style={{ marginBottom: spacing.md }}><SearchField value={search} onChangeText={setSearch} placeholder="Search by name or city" /></View>
          {people.isLoading ? <ActivityIndicator color={colors.brand500} accessibilityLabel="Loading people" /> :
            people.isError ? <ErrorState error={people.error} onRetry={() => void people.refetch()} compact /> :
            items.length === 0 ? <Text style={{ color: colors.gray500, fontFamily: font.body }}>{search.trim() ? 'No one matches your search.' : 'No one to message yet.'}</Text> :
            <ScrollView keyboardShouldPersistTaps="handled">{items.map((p: any) => (
              <View key={p.id} style={{ flexDirection: 'row', alignItems: 'center' }}>
                <Pressable testID="person-row" accessibilityRole="button" style={[s.personRow, { flex: 1 }]} onPress={() => start(p)} disabled={open.isPending}>
                  <View style={s.avatar}><Text style={s.avatarTxt}>{initial(p.displayName ?? p.name)}</Text></View>
                  <Text style={s.name}>{p.displayName ?? p.name ?? 'Member'}</Text>
                </Pressable>
                {/* A profile is reported and blocked by user id; without one there is nothing to send. */}
                {typeof p.userId === 'string' && p.userId ? (
                  <Pressable testID="person-options" onPress={() => setModTarget({ type: 'user', id: p.userId, name: p.displayName ?? p.name, item: p })} hitSlop={10}
                    accessibilityRole="button" accessibilityLabel={`Options for ${p.displayName ?? p.name ?? 'member'}`}>
                    <MoreHorizontal color={colors.gray400} size={18} />
                  </Pressable>
                ) : null}
              </View>
            ))}</ScrollView>}
        </View>
      </View>
      <ModerationSheet target={modTarget} onClose={() => setModTarget(null)} />
    </Modal>
  );
}

const s = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, backgroundColor: colors.white, borderRadius: radius.xl, padding: spacing.md, borderWidth: 1, borderColor: colors.gray100, ...shadow.card },
  avatar: { width: 44, height: 44, borderRadius: 22, backgroundColor: colors.brand500, alignItems: 'center', justifyContent: 'center' },
  avatarTxt: { color: colors.white, fontFamily: font.heading, fontSize: 13 },
  name: { fontSize: fontSize.sm, fontFamily: font.headingSemi, color: colors.gray900 },
  meta: { fontSize: 12, color: colors.gray500, fontFamily: font.body, marginTop: 2 },
  unread: { minWidth: 20, height: 20, borderRadius: 10, backgroundColor: colors.gold500, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 5 },
  unreadTxt: { color: colors.brand700, fontSize: 11, fontFamily: font.bodySemi },

  bubbleWrap: { width: '100%' },
  bubble: { maxWidth: '80%', borderRadius: radius.xl, paddingHorizontal: spacing.md, paddingVertical: 10 },
  bubbleMine: { backgroundColor: colors.brand500, borderBottomRightRadius: 4 },
  bubbleTheirs: { backgroundColor: colors.white, borderWidth: 1, borderColor: colors.gray100, borderBottomLeftRadius: 4 },
  bubbleTxt: { fontSize: fontSize.sm, color: colors.gray800, fontFamily: font.body, lineHeight: 20 },
  bubbleFoot: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, marginTop: 2, marginHorizontal: 4 },
  bubbleTime: { fontSize: 10, color: colors.gray400, fontFamily: font.body },
  report: { fontSize: 11, color: colors.gray500, fontFamily: font.bodySemi },

  composer: { flexDirection: 'row', gap: 8, padding: spacing.sm, backgroundColor: colors.white, borderTopWidth: 1, borderTopColor: colors.gray100 },
  input: { flex: 1, backgroundColor: colors.gray100, borderRadius: radius.full, paddingHorizontal: spacing.md, paddingVertical: 11, fontSize: fontSize.sm, fontFamily: font.body, color: colors.gray900 },
  sendBtn: { width: 42, height: 42, borderRadius: 21, backgroundColor: colors.brand500, alignItems: 'center', justifyContent: 'center' },

  modalBackdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.5)', alignItems: 'center', justifyContent: 'center', padding: spacing.lg },
  modalCard: { backgroundColor: colors.white, borderRadius: radius.xl, padding: spacing.lg, width: '100%', maxWidth: 420, maxHeight: '80%' },
  modalTitle: { fontSize: fontSize.base, fontFamily: font.heading, color: colors.gray900 },
  personRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, paddingVertical: 10 },
});
