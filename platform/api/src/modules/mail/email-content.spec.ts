import { describe, expect, it } from 'vitest';
import { passwordResetEmail, verificationEmail } from '../auth/auth-emails';
import { invitationMail } from '../members/members.service';
import { emailHtml } from './email-content';

const LINK = 'https://umrahconnect.io/verify-email?token=a&b=1';
const EXPIRES = new Date('2026-12-30T12:45:00Z');
const COMPANY = 'VentraM Software Development FZCO';

describe('what every email carries', () => {
  const reset = (locale: string) => passwordResetEmail({ locale, timezone: 'Asia/Qatar', hasPassword: true }, 'Al-Noor', LINK, EXPIRES);
  it.each([
    ['verification, English', verificationEmail({ locale: 'en' }, LINK, EXPIRES)],
    ['verification, Arabic', verificationEmail({ locale: 'ar' }, LINK, EXPIRES)],
    ['reset, English', reset('en')],
    ['reset, Arabic', reset('ar')],
    ['team invitation', invitationMail('Al-Noor', 'FINANCE_MANAGER', LINK, EXPIRES)],
  ])('%s: the link on its own line and the company behind the product', (_name, mail) => {
    expect(mail.text.split('\n')).toContain(LINK);
    expect(mail.text).toContain(COMPANY);
  });

  it('writes an invitation in both languages, with the role in each', () => {
    const { subject, text } = invitationMail('Al-Noor', 'FINANCE_MANAGER', LINK, EXPIRES);
    expect(subject).toBe('Al-Noor invited you to join its team on Umrah Connect | دعوة للانضمام إلى فريق Al-Noor');
    expect(text).toContain('as Finance Manager.');
    expect(text).toContain('مدير المالية');
  });
});

describe('the HTML form of an email', () => {
  it('sets Arabic paragraphs right to left and English ones left to right', () => {
    const html = emailHtml('Hello there\n\nالسلام عليكم\n\n--\n\u200fUmrah Connect منتج');
    expect(html.match(/<p dir="(rtl|ltr)"/g)).toEqual(['<p dir="ltr"', '<p dir="rtl"', '<p dir="rtl"']);
  });
  it('links only a line that is an address, and escapes everything a user can write', () => {
    const html = emailHtml(`<b>Evil</b> see https://evil.test now\n${LINK}`);
    expect(html.match(/<a href/g)).toHaveLength(1);
    expect(html).toContain('href="https://umrahconnect.io/verify-email?token=a&amp;b=1"');
    expect(html).toContain('&lt;b&gt;Evil');
  });
});
