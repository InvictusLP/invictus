import { describe, expect, it } from 'vitest';
import { capLength } from './length.ts';

describe('capLength', () => {
  it('cuts by code point and reports it', () => {
    expect(capLength('abcdef', 3)).toEqual({ text: 'abc', truncated: true });
    expect(capLength('😀😀😀', 2)).toEqual({ text: '😀😀', truncated: true });
  });

  it('keeps text within the cap and refuses a bad cap', () => {
    expect(capLength('abc', 3)).toEqual({ text: 'abc', truncated: false });
    expect(() => capLength('abc', -1)).toThrow(RangeError);
  });
});
