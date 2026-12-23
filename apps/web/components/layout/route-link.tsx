'use client';

import type { ComponentProps, ReactNode } from 'react';
import Link from 'next/link';
import { useCapabilities } from '@/hooks/use-capabilities';

/**
 * A link to a workspace page, shown only when the account may open that page.
 * Use it where a screen points at another area: a person who can read a booking
 * may not be allowed its visa cases, and a link that ends on "no access" helps
 * nobody. `fallback` is what they see instead (nothing by default).
 */
export function RouteLink({ href, fallback = null, ...props }: Omit<ComponentProps<typeof Link>, 'href'> & { href: string; fallback?: ReactNode }) {
  const { canOpen } = useCapabilities();
  return canOpen(href) ? <Link href={href} {...props} /> : <>{fallback}</>;
}
