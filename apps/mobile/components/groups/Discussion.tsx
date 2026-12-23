import { useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, View } from 'react-native';
import { MessageCircle, MessagesSquare } from 'lucide-react-native';
import { alertFailure, confirmAction, SmallButton } from '@/components/Actions';
import { Field } from '@/components/Forms';
import { PagedFooter } from '@/components/ListControls';
import type { ModerationTarget } from '@/components/Moderation';
import { ErrorState, ListState } from '@/components/States';
import { Text } from '@/components/Type';
import { Card, StatusBadge } from '@/components/UI';
import { useApiAction, useApiGet, usePagedList } from '@/hooks/use-api';
import { showMoment } from '@/lib/pure/dates';
import { countLabel } from '@/lib/pure/lists';
import { colors, font, fontSize, spacing } from '@/lib/theme';

interface Entry { id: string; authorName?: string | null; body: string; createdAt: string; isMine?: boolean; canDelete?: boolean }
interface GroupPost extends Entry { isPinned?: boolean; commentCount?: number }

/** A trip group's posts and comments. Who may delete what comes from the server (`canDelete`). */
export function GroupDiscussion({ groupId, canPost, canPin, onReport }: {
  groupId: string; canPost: boolean; canPin: boolean; onReport: (target: ModerationTarget) => void;
}) {
  const posts = usePagedList<GroupPost>(['group', groupId, 'posts'], `/groups/${groupId}/posts`, {}, { limit: 20 });
  const write = useApiAction('group');
  const [body, setBody] = useState('');
  const [pin, setPin] = useState(false);

  const publish = () => write.mutate(
    { path: `/groups/${groupId}/posts`, body: { body: body.trim(), ...(canPin && pin ? { isPinned: true } : {}) } },
    // What was typed stays when the server refuses it.
    { onSuccess: () => { setBody(''); setPin(false); }, onError: alertFailure('Could not post') },
  );
  const remove = (post: GroupPost) => confirmAction('Delete this post?', 'Its comments are deleted too.', 'Delete', () =>
    write.mutate({ method: 'delete', path: `/groups/posts/${post.id}` }, { onError: alertFailure('Could not delete the post') }));

  return (
    <View style={{ gap: spacing.md }}>
      {canPost ? (
        <Card style={{ gap: spacing.sm }}>
          <Field label="Write to the group" value={body} onChangeText={setBody} placeholder="Share an update with the group" multiline maxLength={5000} />
          <View style={s.actions}>
            {canPin ? <SmallButton title={pin ? 'Pinned to top' : 'Pin to top'} tone={pin ? 'primary' : 'quiet'} onPress={() => setPin((v) => !v)} /> : null}
            <SmallButton title="Post" onPress={publish} disabled={!body.trim()} busy={write.isPending} />
          </View>
        </Card>
      ) : null}
      {posts.items.length === 0 ? (
        <ListState query={posts} empty={{ icon: <MessagesSquare color={colors.gray300} size={40} />, title: 'No posts yet', subtitle: canPost ? 'Be the first to share an update.' : undefined }} />
      ) : posts.items.map((post) => (
        <Card key={post.id}>
          <EntryHead entry={post} pinned={post.isPinned} />
          <Text style={s.body}>{post.body}</Text>
          <EntryActions entry={post} type="group_post" onDelete={() => remove(post)} onReport={onReport} />
          <Comments post={post} canPost={canPost} onReport={onReport} />
        </Card>
      ))}
      <PagedFooter loaded={posts.items.length} total={posts.total} hasMore={!!posts.hasNextPage} loading={posts.isFetchingNextPage} failed={posts.isFetchNextPageError} onMore={() => void posts.fetchNextPage()} />
    </View>
  );
}

function Comments({ post, canPost, onReport }: { post: GroupPost; canPost: boolean; onReport: (target: ModerationTarget) => void }) {
  const [open, setOpen] = useState(false);
  const [body, setBody] = useState('');
  const path = `/groups/posts/${post.id}/comments`;
  const comments = useApiGet<Entry[]>(path, undefined, open);
  const write = useApiAction('group', 'get');
  const count = post.commentCount ?? 0;

  const send = () => write.mutate({ path, body: { body: body.trim() } }, { onSuccess: () => setBody(''), onError: alertFailure('Could not comment') });
  const remove = (c: Entry) => confirmAction('Delete this comment?', undefined, 'Delete', () =>
    write.mutate({ method: 'delete', path: `${path}/${c.id}` }, { onError: alertFailure('Could not delete the comment') }));

  return (
    <View style={s.comments}>
      <Pressable onPress={() => setOpen((v) => !v)} style={s.toggle} accessibilityRole="button" accessibilityState={{ expanded: open }}>
        <MessageCircle color={colors.brand600} size={14} />
        <Text style={s.toggleText}>{open ? 'Hide comments' : count > 0 ? countLabel(count, 'comment') : canPost ? 'Comment' : 'No comments'}</Text>
      </Pressable>
      {open ? (
        <>
          {comments.isLoading ? <ActivityIndicator color={colors.brand500} />
            : comments.isError ? <ErrorState error={comments.error} onRetry={() => void comments.refetch()} compact />
            : (comments.data ?? []).map((c) => (
              <View key={c.id} style={s.comment}>
                <EntryHead entry={c} />
                <Text style={s.body}>{c.body}</Text>
                <EntryActions entry={c} type="group_comment" onDelete={() => remove(c)} onReport={onReport} />
              </View>
            ))}
          {canPost ? (
            <>
              <Field label="Your comment" value={body} onChangeText={setBody} placeholder="Write a comment" multiline maxLength={5000} style={{ minHeight: 44 }} />
              <View style={s.actions}><SmallButton title="Send" label="Send comment" onPress={send} disabled={!body.trim()} busy={write.isPending} /></View>
            </>
          ) : null}
        </>
      ) : null}
    </View>
  );
}

function EntryHead({ entry, pinned }: { entry: Entry; pinned?: boolean }) {
  return (
    <View style={s.head}>
      <View style={{ flex: 1 }}>
        <Text style={s.name}>{entry.authorName ?? 'Member'}</Text>
        <Text style={s.meta}>{showMoment(entry.createdAt)}</Text>
      </View>
      {pinned ? <StatusBadge label="Pinned" tone="yellow" /> : null}
    </View>
  );
}

function EntryActions({ entry, type, onDelete, onReport }: { entry: Entry; type: 'group_post' | 'group_comment'; onDelete: () => void; onReport: (target: ModerationTarget) => void }) {
  const name = entry.authorName ?? 'this member';
  const what = type === 'group_post' ? 'post' : 'comment';
  return (
    <View style={s.links}>
      {entry.canDelete ? <Link title="Delete" label={`Delete ${what} by ${name}`} onPress={onDelete} /> : null}
      {entry.isMine ? null : <Link title="Report" label={`Report ${what} by ${name}`} onPress={() => onReport({ type, id: entry.id, name, item: entry })} />}
    </View>
  );
}

function Link({ title, label, onPress }: { title: string; label: string; onPress: () => void }) {
  return <Pressable onPress={onPress} hitSlop={10} accessibilityRole="button" accessibilityLabel={label}><Text style={s.link}>{title}</Text></Pressable>;
}

const s = StyleSheet.create({
  head: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  name: { fontSize: fontSize.sm, fontFamily: font.headingSemi, color: colors.gray900 },
  meta: { fontSize: fontSize.xs, color: colors.gray500, marginTop: 1 },
  body: { fontSize: fontSize.sm, color: colors.gray700, lineHeight: 20, marginTop: spacing.xs },
  actions: { flexDirection: 'row', justifyContent: 'flex-end', gap: spacing.sm },
  links: { flexDirection: 'row', gap: spacing.lg, marginTop: spacing.sm },
  link: { fontSize: fontSize.xs, color: colors.gray500, fontFamily: font.bodySemi },
  comments: { marginTop: spacing.md, paddingTop: spacing.md, borderTopWidth: 1, borderTopColor: colors.gray100, gap: spacing.sm },
  toggle: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingVertical: 4 },
  toggleText: { fontSize: fontSize.xs, color: colors.brand600, fontFamily: font.bodySemi },
  comment: { backgroundColor: colors.gray50, borderRadius: 12, padding: spacing.md },
});
