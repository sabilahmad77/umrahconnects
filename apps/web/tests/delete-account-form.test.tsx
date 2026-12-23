import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * C14 — the "Delete account" form's own submit handler: only a success signs this browser out.
 * A Google-only account is used because it submits without typing a password.
 */
const seen = vi.hoisted(() => ({ submit: null as null | ((event: unknown) => void) }));
const api = vi.hoisted(() => ({ delete: vi.fn() }));
const session = vi.hoisted(() => ({ endLocalSession: vi.fn() }));

vi.mock('../lib/api', () => ({ apiClient: { delete: api.delete } }));
vi.mock('../lib/session', () => ({ endLocalSession: session.endLocalSession }));
vi.mock('../components/ui/system', () => ({
  Dialog: ({ children }: any) => {
    seen.submit = children.props.onSubmit;
    return null;
  },
  Alert: ({ children }: any) => <div>{children}</div>,
  Button: ({ children }: any) => <button>{children}</button>,
  Input: () => <input />,
}));

import { DeleteAccountSection } from '../components/settings/delete-account';

const refused = (status: number, code?: string) => ({ response: { status, data: { success: false, error: { code } } } });
const submit = async () => {
  seen.submit!({ preventDefault: () => {} });
  await new Promise((resolve) => setTimeout(resolve, 0));
};

beforeEach(() => {
  api.delete.mockReset();
  session.endLocalSession.mockReset();
});

describe('confirming account deletion (C14)', () => {
  it('a success signs this browser out with the deletion notice', async () => {
    api.delete.mockResolvedValue({ status: 204, data: '' });
    renderToStaticMarkup(<DeleteAccountSection hasPassword={false} />);
    await submit();
    expect(api.delete).toHaveBeenCalledTimes(1);
    expect(session.endLocalSession).toHaveBeenCalledWith('account-deleted');
  });

  it('no refusal, fault or lost answer signs out', async () => {
    for (const e of [refused(403, 'REAUTH_REQUIRED'), refused(409, 'ORG_OWNER_MUST_TRANSFER'), refused(429), refused(500), new Error('Network Error')]) {
      api.delete.mockRejectedValueOnce(e);
      renderToStaticMarkup(<DeleteAccountSection hasPassword={false} />);
      await submit();
    }
    expect(api.delete).toHaveBeenCalledTimes(5);
    expect(session.endLocalSession).not.toHaveBeenCalled();
  });

  it('after a refusal the person can try again', async () => {
    api.delete.mockRejectedValueOnce(refused(403, 'REAUTH_REQUIRED')).mockResolvedValueOnce({ status: 204, data: '' });
    renderToStaticMarkup(<DeleteAccountSection hasPassword={false} />);
    await submit();
    await submit();
    expect(api.delete).toHaveBeenCalledTimes(2);
    expect(session.endLocalSession).toHaveBeenCalledTimes(1);
  });

  it('a double submit sends one request', async () => {
    api.delete.mockReturnValue(new Promise(() => {}));
    renderToStaticMarkup(<DeleteAccountSection hasPassword={false} />);
    await submit();
    await submit();
    expect(api.delete).toHaveBeenCalledTimes(1);
  });

  it('an account with a password sends nothing until it is typed', async () => {
    renderToStaticMarkup(<DeleteAccountSection hasPassword />);
    await submit();
    expect(api.delete).not.toHaveBeenCalled();
  });
});
