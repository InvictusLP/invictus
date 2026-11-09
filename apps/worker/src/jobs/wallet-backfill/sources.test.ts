import { describe, expect, it } from 'vitest';
import { positionRef } from './sources.ts';

describe('positionRef', () => {
  it.each([
    [0n, '00'],
    [1n, '01'],
    [255n, 'ff'],
    [256n, '0100'],
    [1_556_168n, '17bec8'],
  ])('writes token %s in the fewest big-endian bytes', (tokenId, hex) => {
    expect(positionRef(tokenId).toString('hex')).toBe(hex);
  });
});
