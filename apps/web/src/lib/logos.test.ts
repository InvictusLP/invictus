import { describe, expect, it } from 'vitest';
import { logoSrc } from './logos';

const id = 'a'.repeat(64);

describe('a logo address', () => {
  it('is the CDN origin and the content id', () => {
    expect(logoSrc(id, 'https://cdn.example.com')).toBe(`https://cdn.example.com/logos/${id}`);
  });

  it('is none without an id, a CDN on https, or an id that is not a SHA-256', () => {
    expect(logoSrc(null, 'https://cdn.example.com')).toBeNull();
    expect(logoSrc(id, '')).toBeNull();
    expect(logoSrc(id, 'http://cdn.example.com')).toBeNull();
    for (const bad of ['A'.repeat(64), 'a'.repeat(63), '../../evil', `${id}?x`])
      expect(logoSrc(bad, 'https://cdn.example.com')).toBeNull();
  });
});
