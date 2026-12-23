import { readFileSync } from 'fs';
import { join } from 'path';
import { describe, expect, it } from 'vitest';
import { findBlockedTerm, normalizeText } from './normalize';

const sql = readFileSync(join(__dirname, '../../../prisma/migrations/20261223000100_blocked_terms/migration.sql'), 'utf8');
const starter = [...sql.matchAll(/^ {2}\('(.+)', '(.+)'\)[,;]$/gm)].map(([, term, normalized]) => ({ term, normalized }));
const hit = (text: string) => findBlockedTerm(text, starter)?.term;

describe('content filter matching', () => {
  it('stores the starter list in the form the filter compares, without duplicates', () => {
    expect(starter.length).toBeGreaterThan(30);
    for (const t of starter) expect(normalizeText(t.term), t.term).toBe(t.normalized);
    expect(new Set(starter.map((t) => t.normalized)).size).toBe(starter.length);
  });

  it('finds terms whatever the case, punctuation, vowel marks, stretching or spelling variant', () => {
    for (const text of ['You BITCH!', 'biiiiitch', '#bitch', 'kill   yourself', 'bi\u200Btch', 'ｂｉｔｃｈ']) expect(hit(text), text).toBeTruthy();
    for (const text of ['يا شرموطة', 'شرموطه', 'شَرْمُوطَة', 'شرمـــوطة', 'كس أمك', 'إبن الكلب']) expect(hit(text), text).toBeTruthy();
  });

  it('leaves ordinary religious, travel and everyday wording alone', () => {
    const ordinary = [
      'Assalamu alaikum, our Umrah group leaves Jeddah for Makkah after Fajr.',
      'Hell and Paradise are mentioned in this khutbah. May Allah protect us from the Hellfire.',
      'The disbelievers (kuffar) of Quraysh and the Battle of Badr',
      'Is the food halal? No pork or alcohol, please. The dog at the hotel gate barks.',
      'Passenger sex: female. Assistance needed for class A, Dick Cox and Nick from Scunthorpe.',
      'Sacrifice of the animal (udhiyah), stoning the Jamarat, and ihram rules on intimacy',
      'I was dying of thirst during tawaf, the crowd was killing me',
      'السلام عليكم ورحمة الله وبركاته، موعد الحافلة بعد صلاة الفجر',
      'قُلْ أَعُوذُ بِرَبِّ النَّاسِ',
      'لا يجوز أكل لحم الخنزير، وحكم الكلب في الإسلام',
      'رمي الجمرات وذبح الهدي وأحكام الجماع في الإحرام',
      'كلبهم باسط ذراعيه بالوصيد',
      'قال نيك إن الفندق قريب من الحرم، وأليكس في مكسيكو',
      'عذاب جهنم والكفار والمشركين',
    ];
    for (const text of ordinary) expect(hit(text), text).toBeUndefined();
  });

  it('finds a stretched term that is spelled with a double letter', () => {
    const terms = [{ normalized: 'badd' }, { normalized: 'fool' }, { normalized: 'لله' }];
    for (const text of ['baddddd', 'BADDD', 'foool', 'foooooool', 'fool', 'للللله']) expect(findBlockedTerm(text, terms), text).toBeTruthy();
    for (const text of ['bad', 'baad', 'fol', 'foul']) expect(findBlockedTerm(text, terms), text).toBeUndefined();
  });

  it('matches phrases in order and never inside a longer word', () => {
    const terms = [{ normalized: 'bad deal' }, { normalized: 'ass' }];
    expect(findBlockedTerm('A bad, deal', terms)).toBe(terms[0]);
    expect(findBlockedTerm('deal bad; class assistance passport', terms)).toBeUndefined();
  });
});
