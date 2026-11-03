import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

// The module graph is held by the boundaries check; these are the globals an import rule cannot see.
const FORBIDDEN =
  /\b(?:Date\s*(?:\(|\.\s*now)|new\s+Date|performance\s*\.\s*now|Math\s*\.\s*random|crypto\s*\.|process\s*\.|fetch\s*\(|(?:WebSocket|EventSource|XMLHttpRequest)\b|navigator\s*\.|setTimeout|setInterval|Number\s*\(|parseFloat)/;

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sources(path);
    return entry.name.endsWith('.ts') && !entry.name.endsWith('.test.ts') ? [path] : [];
  });
}

describe('pure core', () => {
  it('recognises the forbidden calls', () => {
    for (const code of [
      'Date()',
      'Date ()',
      'Date . now()',
      'crypto.randomUUID()',
      'fetch (url)',
      'new WebSocket(url)',
      'new globalThis.WebSocket(url)',
      'new EventSource(url)',
      'new XMLHttpRequest()',
      'navigator.sendBeacon(url)',
      'Number(x)',
      'process . env',
    ])
      expect(FORBIDDEN.test(code)).toBe(true);
  });

  it('reads no clock, randomness, environment or network and never makes a number of money', () => {
    const offenders = sources(join(import.meta.dirname)).filter((path) => FORBIDDEN.test(readFileSync(path, 'utf8')));
    expect(offenders).toEqual([]);
  });
});
