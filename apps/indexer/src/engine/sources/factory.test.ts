import { describe, expect, it } from 'vitest';
import { factory } from '../define.ts';
import { childAddress } from './factory.ts';

describe('childAddress', () => {
  const ref = factory({ source: 'Factory', event: 'PoolCreated', parameter: 'pool' });
  it('lower-cases the address a factory event names', () => {
    expect(childAddress(ref, { pool: '0xAbCdEf0123456789aBcDeF0123456789AbCdEf01' })).toBe(
      '0xabcdef0123456789abcdef0123456789abcdef01',
    );
  });
  it('gives nothing for a value that is not an address', () => {
    expect(childAddress(ref, { pool: '0x12' })).toBeUndefined();
    expect(childAddress(ref, { pool: 5n })).toBeUndefined();
    expect(childAddress(ref, {})).toBeUndefined();
  });
});
