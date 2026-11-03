import { searchText } from './search.ts';

export type TextFlag = 'bidi_override' | 'zero_width' | 'confusable';

const BIDI = /[\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/u;
const ZERO_WIDTH = /[\u00AD\u180E\u200B-\u200D\u2060\uFEFF]/u;
const LETTER_SCRIPTS = [/\p{Script=Latin}/u, /\p{Script=Cyrillic}/u, /\p{Script=Greek}/u];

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
