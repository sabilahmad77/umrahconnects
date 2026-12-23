/**
 * What the viewer of one trip group may do, from `GET /groups/:id`.
 * The full record (with `tenantId`) reaches only the organization that runs the group.
 *
 * Pure (no React Native imports) so it can be unit tested with node.
 */
interface GroupAnswer {
  tenantId?: string | null;
  viewer?: {
    canManage?: boolean;
    canRead?: boolean;
    canJoin?: boolean;
    membership?: { role?: string } | null;
    pendingInvite?: { id?: string } | null;
  } | null;
}

export function groupView(group: GroupAnswer | null | undefined) {
  const viewer = group?.viewer;
  const staff = !!group?.tenantId;
  const role = viewer?.membership?.role ?? null;
  const canUpdate = staff && viewer?.canManage === true;
  const inviteId = !role && viewer?.pendingInvite?.id ? viewer.pendingInvite.id : null;
  return {
    staff,
    role,
    canUpdate,
    inviteId,
    canRead: !!role || viewer?.canRead === true,
    canPost: canUpdate || !!role,
    canJoin: !role && viewer?.canJoin === true,
    // As on the website, an owner is not offered to leave.
    canLeave: !!role && role !== 'OWNER',
  };
}
