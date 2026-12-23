import { CommunityGroupDetail } from '@/components/groups/community-group-detail';

export const metadata = { title: 'Group' };

export default async function CommunityGroupPage({ params }: { params: Promise<{ id: string }> }) {
  return <CommunityGroupDetail id={(await params).id} />;
}
