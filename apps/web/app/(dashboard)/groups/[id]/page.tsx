import { GroupDetail } from '@/components/groups/group-detail';

export const metadata = { title: 'Group' };

export default async function GroupDetailPage({ params }: { params: Promise<{ id: string }> }) {
  return <GroupDetail id={(await params).id} />;
}
