import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ posts: [] as any[], comments: [] as any[] }));
const mutation = vi.hoisted(() => () => ({ mutateAsync: () => undefined, isPending: false, variables: undefined }));

vi.mock('../hooks/use-safety', () => ({ useReport: mutation, useBlockUser: mutation, useUnblockUser: mutation }));
vi.mock('../hooks/use-groups', () => ({
  useGroupPosts: () => ({ data: { pages: [{ items: state.posts, total: state.posts.length }] }, isLoading: false, error: null, hasNextPage: false }),
  useGroupPostComments: () => ({ data: state.comments, isLoading: false, error: null }),
  useCreateGroupPost: mutation,
  useCreateGroupPostComment: mutation,
  useDeleteGroupPost: mutation,
  useDeleteGroupPostComment: mutation,
}));

import { GroupDiscussion } from '../components/groups/group-discussion';
import { reportBody, TARGET_NOUN } from '../lib/safety';

const post = (over: object) => ({ id: 'p1', authorName: 'Bilal', body: 'Salam', createdAt: new Date().toISOString(), commentCount: 0, isMine: false, canDelete: false, ...over });
const html = () => renderToStaticMarkup(<GroupDiscussion groupId="g1" canPost={false} canPin={false} />);

beforeEach(() => {
  state.posts = [];
});

describe('reporting in a group discussion', () => {
  it('offers Report on someone else’s post, also to a reader who cannot post', () => {
    state.posts = [post({})];
    expect(html()).toContain('aria-label="Report post by Bilal"');
  });

  it('does not offer it on your own post, which the API refuses, or when ownership is unknown', () => {
    state.posts = [post({ isMine: true, canDelete: true }), post({ id: 'p2', isMine: undefined })];
    expect(html()).not.toContain('Report post');
    expect(html()).toContain('aria-label="Delete post"');
  });

  it('sends the API’s own target types and calls them a post and a comment', () => {
    for (const targetType of ['group_post', 'group_comment'] as const) {
      expect(reportBody({ targetType, targetId: 'x', reason: 'spam' })).toEqual({ body: { targetType, targetId: 'x', reason: 'spam' } });
    }
    expect([TARGET_NOUN.group_post, TARGET_NOUN.group_comment]).toEqual(['post', 'comment']);
  });
});
