import type { Metadata } from 'next';
import { PRIVATE_PAGE } from '@/lib/site';

export const metadata: Metadata = { title: 'Choose a new password', ...PRIVATE_PAGE };

export default function Layout({ children }: { children: React.ReactNode }) {
  return children;
}
