import { expect, it } from 'vitest';
import { shortResult } from './short-result';

it('keeps the sign and the size of a result in a few signs', () => {
  const short = {
    '+$1.1K': '+1.1K',
    '-$149': '-149',
    '+$41.18': '+41',
    '-$99.60': '-100',
    '+$0.42': '+0.42',
    '+$99.6K': '+100K',
    '+$206K': '+206K',
    '$0.00': '0.00',
    '-€3.4M': '-3.4M',
    '+Rp10,3 jt': '+10jt',
    '-Rp1,3 jt': '-1,3jt',
    '+Rp1.234 T': '+Rp1.234 T',
  };
  expect(Object.keys(short).map(shortResult)).toEqual(Object.values(short));
});
