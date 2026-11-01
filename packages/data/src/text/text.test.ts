import { describe, expect, it } from 'vitest';
import { capLength, searchText, textFlags } from './text.ts';

describe('T8: names with bidi overrides, zero-width or confusable characters', () => {
  it('flags a bidi override and keeps the raw text', () => {
    expect(textFlags('US‮DC')).toEqual(['bidi_override']);
  });

  it('flags a zero-width character', () => {
    expect(textFlags('US​DC')).toEqual(['zero_width']);
  });

  it('flags Latin mixed with Cyrillic', () => {
    expect(textFlags('USDС')).toEqual(['confusable']);
  });

  it('flags full-width forms, which NFKC changes, and searches them as ASCII', () => {
    expect(textFlags('ＵＳＤＣ')).toEqual(['confusable']);
    expect(searchText('ＵＳＤＣ')).toBe('USDC');
  });

  it('leaves plain text, and a single non-Latin script, unflagged', () => {
    expect(textFlags('USDC')).toEqual([]);
    expect(textFlags('Доллар')).toEqual([]);
  });
});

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
