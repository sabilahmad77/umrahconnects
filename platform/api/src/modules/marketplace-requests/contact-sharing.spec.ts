import { describe, expect, it } from 'vitest';
import { CONTACT_SHARING_SETTING as NAME, contactSharingOn, contactSharingProblem } from './contact-sharing';

describe('contact sharing setting', () => {
  it('is on unless set to anything other than "true"; a mistyped value is reported', () => {
    const read = (value?: string) => [contactSharingOn((n) => (n === NAME ? value : undefined)), !!contactSharingProblem((n) => (n === NAME ? value : undefined))];
    expect([undefined, '', ' true ', 'false', 'off', 'TRUE'].map(read)).toEqual([
      [true, false], [true, false], [true, false], [false, false], [false, true], [false, true],
    ]);
  });
});
