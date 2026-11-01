export type TextFlag = 'bidi_override' | 'zero_width' | 'confusable';

const BIDI = /[؜‎‏‪-‮⁦-⁩]/u;
const ZERO_WIDTH = /[᠎​-‍⁠﻿]/u;
const LETTER_SCRIPTS = [/\p{Script=Latin}/u, /\p{Script=Cyrillic}/u, /\p{Script=Greek}/u];

/** The text compared in search: Unicode compatibility composition (NFKC). The stored text stays raw. */
export function searchText(text: string): string {
  return text.normalize('NFKC');
}

/**
 * Flags a name or symbol that can mislead a reader: bidi controls, zero-width characters, and look-alikes, meaning
 * letters of Latin, Cyrillic and Greek mixed in one text, or characters that change under NFKC (full-width forms).
 * Flagged text is still stored and shown as text. O(length).
 */
export function textFlags(text: string): TextFlag[] {
  const flags: TextFlag[] = [];
  if (BIDI.test(text)) flags.push('bidi_override');
  if (ZERO_WIDTH.test(text)) flags.push('zero_width');
  const scripts = LETTER_SCRIPTS.filter((script) => script.test(text)).length;
  if (scripts > 1 || searchText(text) !== text) flags.push('confusable');
  return flags;
}

/** At most `max` code points, never splitting a surrogate pair. */
export function capLength(text: string, max: number): { text: string; truncated: boolean } {
  if (!Number.isInteger(max) || max < 0) throw new RangeError('Length cap must be a non-negative integer');
  let kept = '';
  let count = 0;
  for (const point of text) {
    if (count === max) return { text: kept, truncated: true };
    kept += point;
    count += 1;
  }
  return { text, truncated: false };
}
