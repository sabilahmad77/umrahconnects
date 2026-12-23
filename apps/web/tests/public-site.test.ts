import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ARTICLES } from '@/lib/articles';
import { PUBLIC_PAGES, SITE_DESCRIPTION, SITE_URL, pageMetadata } from '@/lib/site';

const ROOT = join(__dirname, '..');
const pageFile = (path: string) => [join(ROOT, 'app', path, 'page.tsx'), join(ROOT, 'app', path, 'layout.tsx')];
const publicSource = () => {
  const files = ['components/public/public-chrome.tsx', 'lib/articles.ts', 'app/page.tsx', 'app/marketplace-preview/page.tsx'];
  for (const path of PUBLIC_PAGES) if (path !== '/') files.push(`app${path}/page.tsx`);
  return files.map((file) => ({ file, text: readFileSync(join(ROOT, file), 'utf8') }));
};

describe('public pages in search results and link previews', () => {
  it('gives every listed page its own title and description', () => {
    for (const path of PUBLIC_PAGES) {
      const source = pageFile(path).filter(existsSync).map((f) => readFileSync(f, 'utf8')).join('\n');
      expect(source, path).toContain('pageMetadata({');
      expect(source, path).toContain(`path: '${path}'`);
      expect(source, `${path} repeats the brand the layout adds`).not.toMatch(/title: '[^']*[—|] Umrah Connect'/);
    }
  });

  it('shares an existing picture and an address on the public site', () => {
    const page = pageMetadata({ title: 'Pricing', description: SITE_DESCRIPTION, path: '/pricing' });
    const [image] = page.openGraph!.images as { url: string }[];
    expect(existsSync(join(ROOT, 'public', image.url))).toBe(true);
    expect(page.alternates!.canonical).toBe('/pricing');
    expect(SITE_URL).toMatch(/^https:\/\//);
  });

  it('publishes no documents beside the site’s images', () => {
    expect(readdirSync(join(ROOT, 'public')).filter((f) => /\.(pdf|docx?|xlsx?)$/i.test(f))).toEqual([]);
  });
});

describe('public page texts', () => {
  it('promise nothing that is not there', () => {
    for (const { file, text } of publicSource()) {
      expect(text, file).not.toMatch(/coming soon|lorem|roadmap|millions of|href="#"/i);
    }
  });

  it('link every resource card to an article, and name sources for official rules', () => {
    const cards = [...readFileSync(join(ROOT, 'app/resources/page.tsx'), 'utf8').matchAll(/t: '([^']+)'.*slug: '([^']+)'/g)];
    expect(cards.length).toBe(ARTICLES.length);
    for (const [, title, slug] of cards) expect(ARTICLES.find((a) => a.slug === slug)?.title).toBe(title);
    for (const article of ARTICLES) expect(!!article.checked).toBe(!!article.sources?.length);
  });
});
