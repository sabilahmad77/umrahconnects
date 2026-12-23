import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ user: null as any, path: '/dashboard' }));
vi.mock('../components/providers/auth-provider', () => ({
  useAuthContext: () => ({ user: state.user, isLoaded: true, setUser: () => {}, logout: async () => {} }),
}));
vi.mock('next/navigation', () => ({ usePathname: () => state.path, useRouter: () => ({ replace: () => {} }) }));
vi.mock('../components/auth/capability-sync', () => ({ CapabilitySync: () => null }));
vi.mock('../components/layout/sidebar', () => ({ Sidebar: () => <nav>menu</nav> }));
vi.mock('../components/layout/header', () => ({ Header: () => <header>header</header> }));
vi.mock('../components/layout/email-verification', () => ({ EmailVerificationNotice: () => null }));

import { WorkspaceShell } from '../components/layout/workspace-shell';

const render = () => renderToStaticMarkup(<WorkspaceShell><p>page content</p></WorkspaceShell>);

describe('somebody who joined without being asked for the terms', () => {
  beforeEach(() => {
    state.path = '/dashboard';
    state.user = {
      id: 'u1', email: 'u@example.test', tenantId: 't1', tenantName: 'Travelers', tenantSlug: 'umrah-connect-travelers', tenantType: 'OPERATOR',
      roles: ['PILGRIM'], dashboardType: 'pilgrim', displayName: 'U', permissions: ['marketplace:listing:read'], tenantStatus: 'ACTIVE', termsRequired: true,
    };
  });

  it('is asked before any page opens, with the texts, a way out and an empty box', () => {
    for (const path of ['/dashboard', '/marketplace', '/settings/anything']) {
      state.path = path;
      const html = render();
      expect(html).toContain('Before you continue');
      expect(html).not.toContain('page content');
      expect(html).not.toContain('menu');
      expect(html).toContain('href="/terms"');
      expect(html).toContain('href="/privacy"');
      expect(html).toContain('Sign out');
      expect(html).not.toContain('checked');
    }
  });

  it('can still open Settings, to delete the account', () => {
    state.path = '/settings';
    expect(render()).toContain('page content');
  });

  it('sees the workspace once accepted', () => {
    state.user = { ...state.user, termsRequired: false };
    state.path = '/marketplace';
    expect(render()).toContain('page content');
  });
});
