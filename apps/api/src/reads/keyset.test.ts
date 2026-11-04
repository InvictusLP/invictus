import { describe, expect, it } from 'vitest';
import { decodeCursor, encodeCursor } from './keyset.ts';

describe('cursor', () => {
  it('round-trips a value and a missing figure', () => {
    expect(decodeCursor(encodeCursor(['12.5', '7']))).toEqual(['12.5', '7']);
    expect(decodeCursor(encodeCursor([null, '7']))).toEqual([null, '7']);
  });

  it.each([
    'not a cursor',
    '',
    Buffer.from('{"a":1}').toString('base64url'),
    Buffer.from('["1","x"]').toString('base64url'),
    Buffer.from(`["${'9'.repeat(65)}","1"]`).toString('base64url'),
  ])('refuses %j', (text) => {
    expect(decodeCursor(text)).toBeUndefined();
  });
});
