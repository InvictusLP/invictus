import { expect, it } from 'vitest';
import { encodingFor } from './encoding.mjs';

it('selects an acceptable compressed representation, preferring Brotli at equal quality', () => {
  expect(encodingFor('gzip, deflate, br, zstd')).toBe('br');
  expect(encodingFor('br;q=0.4, gzip')).toBe('gzip');
  expect(encodingFor('br;q=0, *;q=1')).toBe('gzip');
  expect(encodingFor('GZIP; q=0, br;q=0')).toBe('identity');
  expect(encodingFor(undefined)).toBe('identity');
  expect(encodingFor('br;q=0, gzip;q=0, identity;q=0')).toBeNull();
  expect(encodingFor('gzip;q=0.5, identity;q=1')).toBe('identity');
  expect(encodingFor('*;q=0')).toBeNull();
});
