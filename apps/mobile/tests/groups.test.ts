import { test } from 'node:test';
import assert from 'node:assert/strict';
import { groupView } from '../lib/pure/groups.ts';

test('a visitor may join a public group and see nothing else', () => {
  const view = groupView({ viewer: { canJoin: true, canRead: false } });
  assert.deepEqual(view, { staff: false, role: null, canUpdate: false, inviteId: null, canRead: false, canPost: false, canJoin: true, canLeave: false });
});

test('a member reads, writes and may leave; an owner is not offered to leave', () => {
  const member = groupView({ viewer: { canRead: true, canJoin: true, membership: { role: 'MEMBER' }, pendingInvite: { id: 'i1' } } });
  assert.equal(member.canPost, true);
  assert.equal(member.canLeave, true);
  assert.equal(member.canJoin, false);
  assert.equal(member.inviteId, null);
  assert.equal(groupView({ viewer: { membership: { role: 'OWNER' } } }).canLeave, false);
});

test('managing needs the organization record as well as the permission', () => {
  assert.equal(groupView({ viewer: { canManage: true } }).canUpdate, false);
  assert.equal(groupView({ tenantId: 't1', viewer: { canManage: false } }).canUpdate, false);
  assert.equal(groupView({ tenantId: 't1', viewer: { canManage: true } }).canUpdate, true);
});

test('an invitation is offered until it is answered; no answer means no access', () => {
  assert.equal(groupView({ viewer: { pendingInvite: { id: 'i1' } } }).inviteId, 'i1');
  assert.equal(groupView(null).canRead, false);
});
