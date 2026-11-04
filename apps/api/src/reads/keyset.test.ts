import { describe, expect, it } from 'vitest';
import { decodeCursor, encodeCursor } from './keyset.ts';

const wire = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');

describe('cursor', () => {
  it('round-trips a value and a missing figure for its own sort', () => {
    expect(decodeCursor(encodeCursor('tvl', { value: '12.5', id: '7' }), 'tvl', 'numeric')).toEqual({
      value: '12.5',
      id: '7',
    });
    expect(decodeCursor(encodeCursor('tvl', { value: null, id: '7' }), 'tvl', 'numeric')).toEqual({
      value: null,
      id: '7',
    });
    const at = '2026-11-04 10:00:00.123456+00';
    expect(decodeCursor(encodeCursor('age', { value: at, id: '7' }), 'age', 'timestamptz')?.value).toBe(at);
  });

  it('refuses a cursor handed out for another sort', () => {
    expect(
      decodeCursor(encodeCursor('age', { value: '2026-11-04 10:00:00+00', id: '7' }), 'tvl', 'numeric'),
    ).toBeUndefined();
  });

  it.each([
    ['text that is no cursor', 'not a cursor', 'tvl', 'numeric'],
    ['empty text', '', 'tvl', 'numeric'],
    ['a wrong shape', wire({ a: 1 }), 'tvl', 'numeric'],
    ['a two-part cursor', wire(['1', '1']), 'tvl', 'numeric'],
    ['a non-numeric id', wire(['tvl', '1', 'x']), 'tvl', 'numeric'],
    ['an id past bigint', wire(['tvl', '1', '9223372036854775808']), 'tvl', 'numeric'],
    ['a value over the bound', wire(['tvl', '9'.repeat(65), '1']), 'tvl', 'numeric'],
    ['a non-decimal figure', wire(['tvl', 'abc', '1']), 'tvl', 'numeric'],
    ['a figure in exponent form', wire(['tvl', '1e5', '1']), 'tvl', 'numeric'],
    ['a non-timestamp date', wire(['age', 'yesterday', '1']), 'age', 'timestamptz'],
  ] as const)('refuses %s', (_, text, sort, type) => {
    expect(decodeCursor(text, sort, type)).toBeUndefined();
  });

  it('accepts the largest bigint id', () => {
    expect(decodeCursor(wire(['tvl', '1', '9223372036854775807']), 'tvl', 'numeric')?.id).toBe('9223372036854775807');
  });
});
