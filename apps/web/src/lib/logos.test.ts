import { describe, expect, it } from 'vitest';
import { logoSrc } from './logos';

const id = 'a'.repeat(64);

describe('a logo address', () => {
  it('is the CDN origin and the content id', () => {
    expect(logoSrc(id, 'https://cdn.example.com')).toBe(`https://cdn.example.com/logos/${id}`);
  });

  it.each([' https://CDN.example.com/ ', 'https://cdn.example.com:443', 'https://cdn.example.com/path?x=1#logo'])(
    'normalizes the effective origin: %s',
    (origin) => {
      expect(logoSrc(id, origin)).toBe(`https://cdn.example.com/logos/${id}`);
    },
  );

  it.each(['https://', 'https://?cdn', 'https://#cdn', 'https://[invalid]', 'https://cdn.example.com:bad', '/cdn'])(
    'returns none for a malformed origin without throwing: %s',
    (origin) => {
      expect(logoSrc(id, origin)).toBeNull();
    },
  );

  it('is none without an id, a CDN on https, or an id that is not a SHA-256', () => {
    expect(logoSrc(null, 'https://cdn.example.com')).toBeNull();
    expect(logoSrc(id, '')).toBeNull();
    expect(logoSrc(id, 'http://cdn.example.com')).toBeNull();
    for (const bad of ['A'.repeat(64), 'a'.repeat(63), '../../evil', `${id}?x`])
      expect(logoSrc(bad, 'https://cdn.example.com')).toBeNull();
  });
});
