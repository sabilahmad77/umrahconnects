import { pageMetadata } from '@/lib/site';

export const metadata = pageMetadata({
  title: 'Create an account',
  description: 'Create a free Umrah Connect account to book services, or set up a workspace for your travel, hotel, transport or visa business.',
  path: '/signup',
});

export default function Layout({ children }: { children: React.ReactNode }) {
  return children;
}
