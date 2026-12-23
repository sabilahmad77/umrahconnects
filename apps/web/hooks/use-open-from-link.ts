'use client';

import { useEffect } from 'react';

/** Adds the request to open a page's "add" form to a link to that page. */
export const withNewForm = (href: string) => `${href}?new=1`;

/**
 * Opens a page's "add" form when the link here asked for it, so "Add hotel" on
 * a dashboard starts adding a hotel instead of only opening the list. The
 * request is taken out of the address: reloading does not open the form again.
 */
export function useOpenFromLink(allowed: boolean, open: () => void) {
  useEffect(() => {
    if (!allowed || new URLSearchParams(window.location.search).get('new') !== '1') return;
    window.history.replaceState(null, '', window.location.pathname);
    open();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, as soon as the account's permissions are known
  }, [allowed]);
}
