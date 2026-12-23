import { type ReactElement, useState } from 'react';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { ActivityIndicator, Alert, FlatList, Modal, Pressable, RefreshControl, StyleSheet, View } from 'react-native';
import {
  Bookmark, Heart, MessageCircle, MoreHorizontal, Newspaper, Plus, Send, Share2, X,
} from 'lucide-react-native';
import { GreenHeader, SegmentedTabs, MediaPanel } from '@/components/brand';
import { alertFailure, confirmAction } from '@/components/Actions';
import { Field, FormSheet } from '@/components/Forms';
import { ModerationSheet, type ModerationTarget } from '@/components/Moderation';
import {
  useApiAction, usePagedList, useReactToPost, useSavedPosts, useSavePost, useSocialPost,
} from '@/hooks/use-api';
import { PeopleToFollow } from '@/components/SocialPeople';
import { SocialGroups } from '@/components/SocialGroups';
import { ErrorState, ListState, RequireModule, useRefresh } from '@/components/States';
import { PagedFooter, SearchField, useDebounced } from '@/components/ListControls';
import { countLabel, searchParam } from '@/lib/pure/lists';
import { useAuthStore } from '@/lib/auth-store';
import { hasCapability } from '@/lib/pure/access';
import { describeApiError } from '@/lib/api';
import { colors, font, fontSize, page, radius, shadow, spacing } from '@/lib/theme';
import { SheetBody, useBarInset } from '@/components/Keyboard';
import { Text, TextInput } from '@/components/Type';

type Tab = 'foryou' | 'following' | 'groups' | 'saved';
const initial = (n?: string | null) => (n ?? '').trim()[0]?.toUpperCase() ?? 'U';
const fmtDate = (iso?: string | null) => { const d = new Date(iso ?? ''); return isNaN(d.getTime()) ? '' : d.toLocaleDateString(); };
const authorOf = (item: any): string => item?.author?.displayName ?? item?.author?.handle ?? 'Umrah Traveler';
const POST_TONES = ['green', 'emerald', 'sand', 'navy', 'gold'] as const;

export default function SocialRoute() {
  return <RequireModule module="social"><SocialScreen /></RequireModule>;
}

function SocialScreen() {
  const router = useRouter();
  const canPost = hasCapability(useAuthStore((st) => st.profile), 'social:post:create');
  // A notification about one post opens it with its comments.
  const { post } = useLocalSearchParams<{ post?: string }>();
  const [linked, setLinked] = useState<string | null>(typeof post === 'string' && post ? post : null);
  const [tab, setTab] = useState<Tab>('foryou');
  const [composer, setComposer] = useState(false);

  return (
    <View style={{ flex: 1, backgroundColor: colors.gray50 }}>
      <GreenHeader title="Social Hub" onBack={router.canGoBack() ? () => router.back() : undefined} />
      <SegmentedTabs
        value={tab}
        onChange={setTab}
        tabs={[
          { key: 'foryou', label: 'For You' },
          { key: 'following', label: 'Following' },
          { key: 'groups', label: 'Groups' },
          { key: 'saved', label: 'Saved' },
        ]}
      />
      {tab === 'groups' ? <SocialGroups /> : tab === 'saved' ? <SavedPosts /> : <Feed key={tab} following={tab === 'following'} canPost={canPost} />}
      {canPost && (tab === 'foryou' || tab === 'following') ? <Pressable testID="add" style={s.fab} onPress={() => setComposer(true)} accessibilityRole="button" accessibilityLabel="New post"><Plus color={colors.white} size={24} /></Pressable> : null}
      {composer ? <Composer onClose={() => setComposer(false)} /> : null}
      {linked ? <Comments postId={linked} showPost onClose={() => setLinked(null)} /> : null}
    </View>
  );
}

/** Posts from everyone, or only from people the viewer follows. */
function Feed({ following, canPost }: { following: boolean; canPost: boolean }) {
  const [search, setSearch] = useState('');
  // The server matches post text and hashtags (with or without the leading #).
  const query = searchParam(useDebounced(search));
  const feed = usePagedList(['social', 'feed'], '/social/feed', following ? { search: query, followingOnly: true } : { search: query }, { limit: 20 });

  const empty = query ? { title: 'No posts match your search' }
    : following ? { title: 'No posts from people you follow', subtitle: 'Follow someone above to see their posts here.' }
    : { title: 'No posts yet', subtitle: canPost ? 'Tap + to share your journey.' : undefined };

  return (
    <PostList
      query={feed} items={feed.items} empty={empty}
      header={
        <View style={{ gap: spacing.md }}>
          <SearchField value={search} onChangeText={setSearch} placeholder={following ? 'Search people or posts' : 'Search posts or #hashtags'} />
          {following ? <PeopleToFollow search={query} canFollow={canPost} /> : null}
        </View>
      }
      footer={<PagedFooter loaded={feed.items.length} total={feed.total} hasMore={!!feed.hasNextPage} loading={feed.isFetchingNextPage} failed={feed.isFetchNextPageError} onMore={() => void feed.fetchNextPage()} />}
    />
  );
}

/** Posts the viewer saved, newest first (the server returns the latest 200 still visible to them). */
function SavedPosts() {
  const saved = useSavedPosts();
  return <PostList query={saved} items={saved.data ?? []} empty={{ title: 'No saved posts', subtitle: 'Tap the bookmark on a post to keep it here.' }} />;
}

function PostList({ query, items, empty, header, footer }: {
  query: Parameters<typeof ListState>[0]['query']; items: any[]; empty: { title: string; subtitle?: string }; header?: ReactElement; footer?: ReactElement;
}) {
  const [commentsId, setCommentsId] = useState<string | null>(null);
  const [modTarget, setModTarget] = useState<ModerationTarget | null>(null);
  const [editing, setEditing] = useState<any | null>(null);
  const { refreshing, onRefresh } = useRefresh(query);
  const react = useReactToPost();
  const save = useSavePost();
  const write = useApiAction('social');

  const options = (item: any) => {
    if (item.isMine !== true) return setModTarget({ type: 'post', id: item.id, name: authorOf(item), item });
    Alert.alert('Your post', undefined, [
      { text: 'Edit', onPress: () => setEditing(item) },
      { text: 'Delete', style: 'destructive', onPress: () => confirmAction('Delete this post?', 'Its comments are deleted too.', 'Delete', () =>
        write.mutate({ method: 'delete', path: `/social/posts/${item.id}` }, { onError: alertFailure('Could not delete the post') })) },
      { text: 'Cancel', style: 'cancel' },
    ]);
  };

  return (
    <>
      <FlatList
        contentContainerStyle={{ ...page, padding: spacing.lg, paddingBottom: 130, gap: spacing.md }}
        data={items}
        keyExtractor={(it, i) => String(it?.id ?? i)}
        keyboardShouldPersistTaps="handled"
        ListHeaderComponent={header}
        ListFooterComponent={footer}
        renderItem={({ item, index }) => {
          const image = (Array.isArray(item?.mediaUrls) ? item.mediaUrls[0] : undefined) ?? item?.attachmentUrl;
          return (
            <View style={s.card}>
              <View style={s.head}>
                <View style={s.avatar}><Text style={s.avatarTxt}>{initial(authorOf(item))}</Text></View>
                <View style={{ flex: 1 }}>
                  <Text style={s.name} numberOfLines={1}>{authorOf(item)}</Text>
                  <Text style={s.meta} numberOfLines={1}>{[item?.author?.headline || 'Community', fmtDate(item?.createdAt), item?.editedAt ? 'edited' : null].filter(Boolean).join(' · ')}</Text>
                </View>
                <Pressable testID="post-options" onPress={() => options(item)} hitSlop={10} accessibilityRole="button" accessibilityLabel={`Options for post by ${authorOf(item)}`}>
                  <MoreHorizontal color={colors.gray400} size={18} />
                </Pressable>
              </View>
              {item?.body ? <Text style={s.body}>{item.body}</Text> : null}
              {image ? <MediaPanel tone={POST_TONES[index % POST_TONES.length]} height={200} image={image} style={{ borderRadius: radius.lg, marginTop: spacing.sm }} /> : null}
              <View style={s.actions}>
                <Pressable testID="post-like" style={s.action} onPress={() => react.mutate({ postId: item.id, type: 'LIKE' }, { onError: alertFailure('Could not like the post') })} hitSlop={6}
                  accessibilityRole="button" accessibilityLabel={`Like, ${item?.likeCount ?? 0}`} accessibilityState={{ selected: !!item?.likedByMe }}>
                  <Heart color={colors.red500} fill={item?.likedByMe ? colors.red500 : 'none'} size={18} /><Text style={s.aText}>{item?.likeCount ?? 0}</Text>
                </Pressable>
                <Pressable testID="post-comments" style={s.action} onPress={() => setCommentsId(item.id)} hitSlop={6} accessibilityRole="button" accessibilityLabel={`Comments, ${item?.commentCount ?? 0}`}>
                  <MessageCircle color={colors.blue500} size={18} /><Text style={s.aText}>{item?.commentCount ?? 0}</Text>
                </Pressable>
                <Pressable style={s.action} onPress={() => react.mutate({ postId: item.id, type: 'SHARE' }, { onError: alertFailure('Could not share the post') })} hitSlop={6}
                  accessibilityRole="button" accessibilityLabel={`Share, ${item?.shareCount ?? 0}`}>
                  <Share2 color={colors.green600} size={18} /><Text style={s.aText}>{item?.shareCount ?? 0}</Text>
                </Pressable>
                <View style={{ flex: 1 }} />
                <Pressable style={s.action} onPress={() => save.mutate({ postId: item.id }, { onError: alertFailure('Could not save the post') })} hitSlop={6}
                  accessibilityRole="button" accessibilityLabel={item?.savedByMe ? 'Remove from saved' : 'Save post'}>
                  <Bookmark color={colors.gold600} fill={item?.savedByMe ? colors.gold600 : 'none'} size={18} />
                </Pressable>
              </View>
            </View>
          );
        }}
        ListEmptyComponent={<ListState query={query} skeletonHeight={200} empty={{ icon: <Newspaper color={colors.gray300} size={40} />, ...empty }} />}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} />}
      />
      {commentsId ? <Comments postId={commentsId} onClose={() => setCommentsId(null)} /> : null}
      {editing ? <Composer post={editing} onClose={() => setEditing(null)} /> : null}
      <ModerationSheet target={commentsId ? null : modTarget} onClose={() => setModTarget(null)} />
    </>
  );
}

/** Writes a new post, or edits one of the viewer's own. What was typed stays when the server refuses it. */
function Composer({ post, onClose }: { post?: { id: string; body?: string | null }; onClose: () => void }) {
  const [text, setText] = useState(post?.body ?? '');
  const [error, setError] = useState<string | null>(null);
  const write = useApiAction('social');
  const submit = () => {
    if (!text.trim()) return setError('Write something first.');
    setError(null);
    write.mutate(
      post ? { method: 'put', path: `/social/posts/${post.id}`, body: { content: text.trim() } } : { path: '/social/posts', body: { content: text.trim(), visibility: 'PUBLIC', type: 'UPDATE' } },
      { onSuccess: onClose, onError: (e) => setError(describeApiError(e).message) },
    );
  };
  return (
    <FormSheet title={post ? 'Edit post' : 'Share a post'} cta={post ? 'Save' : 'Post'} busy={write.isPending} error={error} onClose={onClose} onSubmit={submit}>
      <Field label="Your post" placeholder="Share an update from your Umrah journey" value={text} onChangeText={setText} multiline autoFocus maxLength={2000} style={{ minHeight: 200, fontSize: fontSize.base }} />
    </FormSheet>
  );
}

function Comments({ postId, showPost, onClose }: { postId: string; showPost?: boolean; onClose: () => void }) {
  const path = `/social/posts/${postId}/comments`;
  const post = useSocialPost(showPost ? postId : undefined);
  const comments = usePagedList(['social', 'post', postId, 'comments'], path, {}, { limit: 20 });
  const write = useApiAction('social');
  const barInset = useBarInset();
  const [text, setText] = useState('');
  const [replyTo, setReplyTo] = useState<any | null>(null);
  const [editing, setEditing] = useState<any | null>(null);
  const [modTarget, setModTarget] = useState<ModerationTarget | null>(null);

  const reset = () => { setText(''); setReplyTo(null); setEditing(null); };
  const submit = () => {
    if (!text.trim()) return;
    write.mutate(
      editing ? { method: 'put', path: `${path}/${editing.id}`, body: { body: text.trim() } }
        : { path, body: { body: text.trim(), ...(replyTo ? { parentId: replyTo.id } : {}) } },
      { onSuccess: reset, onError: alertFailure(editing ? 'Could not save the comment' : 'Comment failed') },
    );
  };
  const options = (c: any) => {
    if (c.isMine !== true) return setModTarget({ type: 'comment', id: c.id, name: c.author?.displayName, item: c });
    Alert.alert('Your comment', undefined, [
      { text: 'Edit', onPress: () => { setReplyTo(null); setEditing(c); setText(c.body ?? ''); } },
      { text: 'Delete', style: 'destructive', onPress: () => confirmAction('Delete this comment?', undefined, 'Delete', () =>
        write.mutate({ method: 'delete', path: `${path}/${c.id}` }, { onError: alertFailure('Could not delete the comment') })) },
      { text: 'Cancel', style: 'cancel' },
    ]);
  };
  const reply = (c: any) => { setEditing(null); setText(''); setReplyTo(c); };

  return (
    <Modal visible animationType="slide" presentationStyle="formSheet" onRequestClose={onClose}>
      <SheetBody bar>
        <View style={s.mHead}>
          <Pressable testID="comments-close" onPress={onClose} hitSlop={8} accessibilityRole="button" accessibilityLabel="Close"><X size={24} color={colors.gray600} /></Pressable>
          <Text style={s.mTitle}>{showPost ? 'Post' : 'Comments'}</Text>
          <View style={{ width: 24 }} />
        </View>
        <FlatList
          contentContainerStyle={{ ...page, padding: spacing.lg, gap: spacing.sm }}
          data={comments.items}
          style={{ flex: 1 }}
          keyboardShouldPersistTaps="handled"
          keyExtractor={(c, i) => String(c?.id ?? i)}
          ListHeaderComponent={!showPost ? null : post.isLoading ? <ActivityIndicator color={colors.brand500} /> : post.isError ? <ErrorState error={post.error} onRetry={() => void post.refetch()} compact /> : (
            <View style={s.card}>
              <Text style={s.name}>{authorOf(post.data)}</Text>
              <Text style={s.meta}>{fmtDate(post.data?.createdAt)}</Text>
              <Text style={[s.body, { marginTop: spacing.sm }]}>{post.data?.body ?? ''}</Text>
            </View>
          )}
          renderItem={({ item }) => <CommentCard comment={item} path={path} onOptions={options} onReply={reply} />}
          ListEmptyComponent={showPost && post.isError ? null : <ListState query={comments} skeletonHeight={60} empty={{ icon: <MessageCircle color={colors.gray300} size={32} />, title: 'No comments', subtitle: 'Be the first to reply.' }} />}
          ListFooterComponent={<PagedFooter loaded={comments.items.length} total={comments.total} hasMore={!!comments.hasNextPage} loading={comments.isFetchingNextPage} failed={comments.isFetchNextPageError} onMore={() => void comments.fetchNextPage()} />}
        />
        {replyTo || editing ? (
          <View style={s.context}>
            <Text style={[s.meta, { flex: 1 }]} numberOfLines={1}>{editing ? 'Editing your comment' : `Replying to ${replyTo.author?.displayName ?? 'member'}`}</Text>
            <Pressable onPress={reset} hitSlop={10} accessibilityRole="button"><Text style={s.link}>Cancel</Text></Pressable>
          </View>
        ) : null}
        <View style={[s.cBar, { paddingBottom: spacing.sm + barInset }]}>
          <TextInput testID="comment-text" placeholder={replyTo ? 'Write a reply…' : 'Write a comment…'} accessibilityLabel="Comment" placeholderTextColor={colors.gray400} value={text} onChangeText={setText} style={s.cInput} maxLength={1000} />
          <Pressable testID="comment-send" onPress={submit} disabled={write.isPending || !text.trim()} style={s.send} accessibilityRole="button" accessibilityLabel="Send">
            {write.isPending ? <ActivityIndicator color={colors.white} size="small" /> : <Send color={colors.white} size={18} />}
          </Pressable>
        </View>
      </SheetBody>
      <ModerationSheet target={modTarget} onClose={() => setModTarget(null)} />
    </Modal>
  );
}

function CommentCard({ comment, path, onOptions, onReply }: { comment: any; path: string; onOptions: (c: any) => void; onReply?: (c: any) => void }) {
  const [open, setOpen] = useState(false);
  const count = comment.replyCount ?? 0;
  const replies = usePagedList(['social', 'replies', comment.id], path, { parentId: comment.id }, { enabled: open, limit: 20 });
  return (
    <View style={onReply ? s.card : s.reply}>
      <View style={{ flexDirection: 'row', gap: spacing.sm }}>
        <View style={[s.avatar, { width: 32, height: 32 }]}><Text style={[s.avatarTxt, { fontSize: 12 }]}>{initial(comment.author?.displayName)}</Text></View>
        <View style={{ flex: 1 }}>
          <Text style={s.name}>{comment.author?.displayName ?? 'User'}</Text>
          <Text style={s.meta}>{[fmtDate(comment.createdAt), comment.editedAt ? 'edited' : null].filter(Boolean).join(' · ')}</Text>
          <Text style={[s.body, { marginTop: 2 }]}>{comment.body ?? ''}</Text>
        </View>
        <Pressable testID="comment-options" onPress={() => onOptions(comment)} hitSlop={10} accessibilityRole="button" accessibilityLabel={`Options for comment by ${comment.author?.displayName ?? 'user'}`}>
          <MoreHorizontal color={colors.gray400} size={16} />
        </Pressable>
      </View>
      {onReply ? (
        <View style={s.links}>
          <Pressable onPress={() => { setOpen(true); onReply(comment); }} hitSlop={8} accessibilityRole="button"><Text style={s.link}>Reply</Text></Pressable>
          {count > 0 ? <Pressable onPress={() => setOpen((v) => !v)} hitSlop={8} accessibilityRole="button" accessibilityState={{ expanded: open }}><Text style={s.link}>{open ? 'Hide replies' : countLabel(count, 'reply', 'replies')}</Text></Pressable> : null}
        </View>
      ) : null}
      {open ? (
        <View style={{ gap: spacing.sm }}>
          {replies.isLoading ? <ActivityIndicator color={colors.brand500} /> : replies.isError ? <ErrorState error={replies.error} onRetry={() => void replies.refetch()} compact />
            : replies.items.map((r: any) => <CommentCard key={r.id} comment={r} path={path} onOptions={onOptions} />)}
          {replies.hasNextPage ? <Pressable onPress={() => void replies.fetchNextPage()} hitSlop={8} accessibilityRole="button"><Text style={s.link}>More replies</Text></Pressable> : null}
        </View>
      ) : null}
    </View>
  );
}

const s = StyleSheet.create({
  card: { backgroundColor: colors.white, borderRadius: radius.xl, padding: spacing.lg, borderWidth: 1, borderColor: colors.gray100, ...shadow.card },
  head: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, marginBottom: spacing.sm },
  avatar: { width: 42, height: 42, borderRadius: radius.full, backgroundColor: colors.brand500, alignItems: 'center', justifyContent: 'center' },
  avatarTxt: { color: colors.white, fontFamily: font.heading, fontSize: fontSize.base },
  name: { fontSize: fontSize.sm, fontFamily: font.headingSemi, color: colors.gray900 },
  meta: { fontSize: 11, color: colors.gray400, fontFamily: font.body, marginTop: 1 },
  body: { fontSize: fontSize.sm, color: colors.gray700, fontFamily: font.body, lineHeight: 21 },
  actions: { flexDirection: 'row', alignItems: 'center', gap: spacing.lg, marginTop: spacing.md, paddingTop: spacing.sm, borderTopWidth: 1, borderTopColor: colors.gray100 },
  action: { flexDirection: 'row', alignItems: 'center', gap: 5, paddingVertical: 2 },
  aText: { fontSize: 12, color: colors.gray600, fontFamily: font.bodyMedium },

  fab: { position: 'absolute', bottom: 100, right: 20, width: 54, height: 54, borderRadius: 27, backgroundColor: colors.gold500, alignItems: 'center', justifyContent: 'center', ...shadow.raised },

  mHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', padding: spacing.md, borderBottomWidth: 1, borderBottomColor: colors.gray100, backgroundColor: colors.white },
  mTitle: { fontSize: fontSize.base, fontFamily: font.heading, color: colors.gray900 },
  context: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, paddingHorizontal: spacing.md, paddingVertical: spacing.sm, backgroundColor: colors.gray50, borderTopWidth: 1, borderTopColor: colors.gray100 },
  links: { flexDirection: 'row', gap: spacing.lg, marginTop: spacing.sm, marginLeft: 40 },
  link: { fontSize: fontSize.xs, color: colors.brand600, fontFamily: font.bodySemi },
  reply: { marginTop: spacing.sm, marginLeft: spacing.lg, paddingLeft: spacing.md, borderLeftWidth: 2, borderLeftColor: colors.gray100 },

  cBar: { flexDirection: 'row', gap: 8, padding: spacing.sm, borderTopWidth: 1, borderTopColor: colors.gray100, backgroundColor: colors.white },
  cInput: { flex: 1, backgroundColor: colors.gray100, borderRadius: radius.xl, paddingHorizontal: spacing.md, paddingVertical: spacing.sm, fontSize: fontSize.sm, fontFamily: font.body },
  send: { width: 40, height: 40, borderRadius: 20, backgroundColor: colors.brand500, alignItems: 'center', justifyContent: 'center' },
});
