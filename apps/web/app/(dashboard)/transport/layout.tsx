/**
 * The page is a client component, which cannot set its own browser-tab title. The
 * template is repeated because a plain title here would drop it for the pages below.
 */
export const metadata = { title: { default: 'Transport', template: '%s | Umrah Connect' } };

export default function Layout({ children }: { children: React.ReactNode }) {
  return children;
}
