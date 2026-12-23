import type { Metadata } from 'next';
import { PRIVATE_PAGE } from '@/lib/site';

export const metadata: Metadata = { title: 'Confirm your email', ...PRIVATE_PAGE };

export default function Layout({ children }: { children: React.ReactNode }) {
  return children;
}
