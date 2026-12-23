import Link from 'next/link';
import { cn } from '@/lib/utils';
import { areaLinksFor, type AccessSubject } from '@/lib/workspace-access';

/** Moves between the pages of an area that the account's menu shows as one entry. */
export function AreaLinks({ user, pathname }: { user: AccessSubject; pathname: string }) {
  const area = areaLinksFor(user, pathname);
  if (!area) return null;
  return (
    <nav aria-label={`${area.name} pages`} className="mb-5 overflow-x-auto border-b border-gray-200">
      <ul className="flex w-max gap-1">
        {area.items.map((i) => {
          const current = i.href === pathname;
          return (
            <li key={i.href}>
              <Link
                href={i.href}
                aria-current={current ? 'page' : undefined}
                className={cn(
                  'inline-flex min-h-11 items-center whitespace-nowrap border-b-2 px-3 text-sm font-medium',
                  current ? 'border-brand-600 text-brand-700' : 'border-transparent text-gray-700 hover:border-gray-300 hover:text-gray-900',
                )}
              >
                {i.label}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
