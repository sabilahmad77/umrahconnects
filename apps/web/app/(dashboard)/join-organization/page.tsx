import { JoinOrganization } from '@/components/team/join-organization';

// The page URL carries a single-use invitation token until the client strips it:
// never send it onward in a Referer.
export const metadata = { title: 'Organization invitation', referrer: 'no-referrer' as const };

export default function JoinOrganizationPage() {
  return <JoinOrganization />;
}
