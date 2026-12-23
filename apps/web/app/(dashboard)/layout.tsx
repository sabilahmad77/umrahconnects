import type { Metadata } from 'next';
import { PRIVATE_PAGE } from '@/lib/site';
import { WorkspaceShell } from '@/components/layout/workspace-shell';

export const metadata: Metadata = PRIVATE_PAGE;

/** Every signed-in page renders inside the workspace shell, which also decides route access. */
export default function DashboardLayout({ children }: { children: React.ReactNode }) {
  return <WorkspaceShell>{children}</WorkspaceShell>;
}
