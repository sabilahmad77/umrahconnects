import { pageMetadata } from '@/lib/site';

export const metadata = pageMetadata({
  title: 'Umrah marketplace',
  description: 'Browse hotels, transport, visa services, guides, catering and Umrah packages from providers on Umrah Connect. No account needed to look.',
  path: '/marketplace-preview',
});

export default function Layout({ children }: { children: React.ReactNode }) {
  return children;
}
