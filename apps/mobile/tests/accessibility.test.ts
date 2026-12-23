import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { test } from 'node:test';

/**
 * Screen-reader and contrast rules for the app, checked in the source because
 * the pure test runner does not render React Native.
 */
const ROOT = new URL('../', import.meta.url);

const sources = ['app', 'components'].flatMap((dir) =>
  readdirSync(new URL(dir, ROOT), { recursive: true })
    .map(String)
    .filter((name) => name.endsWith('.tsx'))
    .map((name) => ({ file: `${dir}/${name}`, text: readFileSync(new URL(`${dir}/${name}`, ROOT), 'utf8') })),
);

/** Every opening tag of the named components, with its attributes. A type such as `useRef<FlatList>` is not a tag. */
function openingTags(text: string, names: string[]): { attributes: string; end: number; name: string; line: number }[] {
  const tags: { attributes: string; end: number; name: string; line: number }[] = [];
  for (const match of text.matchAll(new RegExp(`(?<!\\w)<(${names.join('|')})(?=[\\s>])`, 'g'))) {
    const start = match.index + match[0].length;
    let depth = 0;
    let end = start;
    // A ">" inside {…} belongs to an expression such as an arrow function.
    for (; end < text.length; end += 1) {
      if (text[end] === '{') depth += 1;
      else if (text[end] === '}') depth -= 1;
      else if (text[end] === '>' && depth === 0) break;
    }
    tags.push({ attributes: text.slice(start, end), end: end + 1, name: match[1], line: text.slice(0, match.index).split('\n').length });
  }
  return tags;
}

test('every touchable says what it is to a screen reader', () => {
  const missing = sources.flatMap(({ file, text }) =>
    openingTags(text, ['Pressable', 'TouchableOpacity'])
      // Long-press message bubbles carry a hint; layout-only backdrops opt out.
      .filter(({ attributes }) => !/accessibilityRole|accessibilityHint|accessible=\{false\}/.test(attributes))
      .map(({ line }) => `${file}:${line}`),
  );
  assert.deepEqual(missing, []);
});

/** Cards and rows that show text of their own. */
const CARD = /<\w*Card\b|<StatusBadge\b|<ListingStatus\b|<Item\b/;

test('every touchable without visible text has a label', () => {
  const missing = sources.flatMap(({ file, text }) =>
    openingTags(text, ['Pressable', 'TouchableOpacity'])
      .filter(({ attributes, end, name }) => {
        const content = text.slice(end, text.indexOf(`</${name}>`, end));
        return !content.includes('<Text') && !CARD.test(content) && !/accessibilityLabel|accessible=\{false\}/.test(attributes);
      })
      .map(({ line }) => `${file}:${line}`),
  );
  assert.deepEqual(missing, []);
});

test('a tappable card is read out in full', () => {
  // A label on the card replaces all the text in it, such as a status or an expired license.
  const hidden = sources.flatMap(({ file, text }) =>
    openingTags(text, ['Pressable', 'TouchableOpacity'])
      .filter(({ attributes, end, name }) => {
        const content = text.slice(end, text.indexOf(`</${name}>`, end));
        return attributes.includes('accessibilityLabel') && CARD.test(content);
      })
      .map(({ line }) => `${file}:${line}`),
  );
  assert.deepEqual(hidden, []);
});

test('every text field has a label that stays once it is filled in', () => {
  const missing = sources
    .filter(({ file }) => file !== 'app/_layout.tsx') // sets the default font on TextInput, renders none
    .flatMap(({ file, text }) =>
      openingTags(text, ['TextInput'])
        .filter(({ attributes }) => !attributes.includes('accessibilityLabel'))
        .map(({ line }) => `${file}:${line}`),
    );
  assert.deepEqual(missing, []);
});

test('the first tap works while the keyboard is open', () => {
  // Without this, any list or page around the button, even one behind an open form, takes the first tap to close the keyboard.
  const missing = sources.flatMap(({ file, text }) =>
    openingTags(text, ['(?:Animated\\.)?(?:ScrollView|FlatList|SectionList|VirtualizedList)'])
      .filter(({ attributes }) => !attributes.includes('keyboardShouldPersistTaps="handled"'))
      .map(({ line }) => `${file}:${line}`),
  );
  assert.deepEqual(missing, []);
});

test('text colors reach 4.5:1 on the backgrounds they are used on', () => {
  const theme = readFileSync(new URL('lib/theme.ts', ROOT), 'utf8');
  const hex = (name: string) => {
    const found = new RegExp(`\\b${name}:\\s*'#([0-9A-Fa-f]{6})'`).exec(theme);
    assert.ok(found, `${name} is not in lib/theme.ts`);
    return found[1];
  };
  const luminance = (name: string) => {
    const [r, g, b] = [0, 2, 4]
      .map((i) => parseInt(hex(name).slice(i, i + 2), 16) / 255)
      .map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const pairs: [string, string][] = [
    ['gray400', 'white'], ['gray400', 'gray50'], ['gray400', 'gray100'], ['gray500', 'gray50'], ['gray600', 'gray100'],
    ['gold700', 'white'], ['gold700', 'gray50'], ['yellow600', 'yellow50'], ['green700', 'green50'], ['blue700', 'blue50'],
    ['red600', 'red50'], ['purple600', 'purple50'], ['brand700', 'gold500'], ['white', 'brand500'],
  ];
  for (const [text, background] of pairs) {
    const [light, dark] = [luminance(text), luminance(background)].sort((a, b) => b - a);
    const ratio = (light + 0.05) / (dark + 0.05);
    assert.ok(ratio >= 4.5, `${text} on ${background} is ${ratio.toFixed(2)}:1`);
  }
  const goldText = sources.filter(({ text }) => /fontSize:[^}\n]*color: colors\.gold[56]00/.test(text)).map(({ file }) => file);
  assert.deepEqual(goldText, [], 'gold500 and gold600 are too light for text');
});

test('a country name typed into a 2-letter field is refused, not cut to another country', () => {
  // "Pakistan" cut to two letters is Panama, and "Indonesia" is India. The form's own check explains the code instead.
  for (const { file, text } of sources) assert.ok(!/maxLength=\{[23]\}/.test(text), file);
});
