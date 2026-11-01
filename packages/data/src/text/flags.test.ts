import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { textFlags } from './flags.ts';
import { searchText } from './search.ts';

describe('T8: names with bidi overrides, zero-width or confusable characters', () => {
  it('flags a bidi override and keeps the raw text', () => {
    expect(textFlags('US\u202EDC')).toEqual(['bidi_override']);
  });

  it('flags a zero-width character', () => {
    expect(textFlags('US\u200BDC')).toEqual(['zero_width']);
  });

  it('flags a soft hyphen', () => {
    expect(textFlags('US\u00ADDC')).toEqual(['zero_width']);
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

describe('flags source', () => {
  it('writes every invisible character as an escape, so the source holds none', () => {
    const source = readFileSync(new URL('./flags.ts', import.meta.url), 'utf8');
    expect(source).not.toMatch(/[\u00AD\u061C\u180E\u200B-\u200F\u202A-\u202E\u2060\u2066-\u2069\uFEFF]/u);
  });
});
