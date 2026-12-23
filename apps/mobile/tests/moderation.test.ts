import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  blockedUsers, blockTargetUserId, conversationName, isBlockedError, moderationActions, REPORT_NOTE_MAX, REPORT_REASONS, reportBody, reportTitle,
} from '../lib/pure/moderation.ts';

test('a report carries the target, a known reason and an optional note', () => {
  assert.deepEqual(reportBody('post', 'p1', 'spam'), { targetType: 'post', targetId: 'p1', reason: 'spam' });
  assert.deepEqual(reportBody('comment', 'c1', 'abuse', '  rude  '), { targetType: 'comment', targetId: 'c1', reason: 'abuse', note: 'rude' });
  assert.deepEqual(reportBody('message', 'm1', 'other', '   '), { targetType: 'message', targetId: 'm1', reason: 'other' });
  assert.deepEqual(reportBody('user', 'u1', 'impersonation'), { targetType: 'user', targetId: 'u1', reason: 'impersonation' });
  assert.equal(reportBody('post', 'p1', 'x'.repeat(4), 'n'.repeat(900))?.note, undefined);
  assert.equal(REPORT_NOTE_MAX, 1000);
  assert.equal(reportBody('post', 'p1', 'spam', 'n'.repeat(1000))?.note?.length, 1000);
  assert.equal(reportBody('post', 'p1', 'spam', 'n'.repeat(1500))?.note?.length, 1000);
});

test('a direct message is titled with the other person, a named conversation with its name', () => {
  assert.equal(conversationName({ name: null, other: { displayName: 'Aisha' } }), 'Aisha');
  assert.equal(conversationName({ name: 'Group A', other: { displayName: 'Aisha' } }), 'Group A');
  assert.equal(conversationName({ name: null, other: null }), 'Conversation');
  assert.equal(conversationName(undefined), 'Conversation');
});

test('the reasons are exactly the server enum, all lowercase', () => {
  assert.deepEqual(REPORT_REASONS.map((r) => r.key), ['spam', 'abuse', 'inappropriate', 'impersonation', 'other']);
  for (const old of ['harassment', 'hate', 'sexual', 'violence', 'SPAM']) assert.equal(reportBody('post', 'p1', old), null);
});

test('a report without a target or with an unknown reason is not sent', () => {
  assert.equal(reportBody('post', '', 'spam'), null);
  assert.equal(reportBody('post', undefined, 'spam'), null);
  assert.equal(reportBody('post', 'p1', 'not-a-reason'), null);
  assert.equal(REPORT_REASONS.every((r) => reportBody('post', 'p1', r.key) !== null), true);
});

test('report titles name the thing being reported', () => {
  assert.equal(reportTitle('post'), 'Report this post');
  assert.equal(reportTitle('user'), 'Report this profile');
  assert.notEqual(reportTitle('group_post'), reportTitle('group_comment'));
});

test('a group entry names its author by user id', () => {
  assert.equal(reportBody('group_post', 'g1', 'spam')?.targetType, 'group_post');
  assert.equal(blockTargetUserId({ authorId: 'user-4', authorName: 'A' }), 'user-4');
  // Without the group shape, an author id may be a social account and is not used.
  assert.equal(blockTargetUserId({ authorId: 'acct-4' }), null);
});

test('block uses a user id, never a social-account id', () => {
  assert.equal(blockTargetUserId({ author: { id: 'acct-1', displayName: 'A' } }), null);
  assert.equal(blockTargetUserId({ senderId: 'acct-2', sender: { id: 'acct-2' } }), null);
  assert.equal(blockTargetUserId({ author: { id: 'acct-1', userId: 'user-1' } }), 'user-1');
  assert.equal(blockTargetUserId({ sender: { userId: 'user-2' } }), 'user-2');
  assert.equal(blockTargetUserId({ id: 'acct-3', userId: 'user-3', displayName: 'P' }), 'user-3');
  assert.equal(blockTargetUserId(null), null);
});

test('your own content offers neither report nor block', () => {
  assert.deepEqual(moderationActions({ isMine: true, author: { userId: 'me' } }, 'me'), { report: false, block: null });
  assert.deepEqual(moderationActions({ author: { userId: 'u9' } }, 'me'), { report: true, block: 'u9' });
  assert.deepEqual(moderationActions({ author: { id: 'acct' } }, 'me'), { report: true, block: null });
  assert.deepEqual(moderationActions({ userId: 'me' }, 'me'), { report: true, block: null });
});

test('a DM refused with 403 BLOCKED is recognised', () => {
  assert.equal(isBlockedError(403, 'BLOCKED'), true);
  assert.equal(isBlockedError(403, 'FORBIDDEN'), false);
  assert.equal(isBlockedError(400, 'BLOCKED'), false);
  assert.equal(isBlockedError(undefined, undefined), false);
});

test('the blocked list reads the server shape', () => {
  assert.deepEqual(
    blockedUsers([{ userId: 'u7', displayName: 'Yusuf', avatarUrl: null, blockedAt: '2026-12-22T00:00:00Z' }]),
    [{ userId: 'u7', name: 'Yusuf' }],
  );
});

test('the author and sender user ids the API now returns turn on Block', () => {
  assert.deepEqual(moderationActions({ id: 'p1', author: { id: 'acct-1', userId: 'u1' } }, 'me'), { report: true, block: 'u1' });
  assert.deepEqual(moderationActions({ id: 'm1', senderId: 'acct-2', sender: { userId: 'u2' } }, 'me'), { report: true, block: 'u2' });
  assert.deepEqual(moderationActions({ id: 'm2', senderId: 'acct-2', senderUserId: 'u2' }, 'me'), { report: true, block: 'u2' });
});

test('the blocked list reads common shapes and skips rows without a user id', () => {
  assert.deepEqual(blockedUsers([{ blockedUserId: 'u1', displayName: 'Ali' }, { foo: 1 }]), [{ userId: 'u1', name: 'Ali' }]);
  assert.deepEqual(blockedUsers({ items: [{ user: { id: 'u2', firstName: 'Sara', lastName: 'K' } }] }), [{ userId: 'u2', name: 'Sara K' }]);
  assert.deepEqual(blockedUsers({ items: [{ userId: 'u3' }] }), [{ userId: 'u3', name: 'Member' }]);
  assert.deepEqual(blockedUsers(undefined), []);
});
