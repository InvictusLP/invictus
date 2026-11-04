import { describe, expect, it } from 'vitest';
import { CHAIN_SLUGS, chainIdOf, slugOf } from './slug.ts';

describe('chain slug', () => {
  it('maps each of the seven chains both ways', () => {
    expect(CHAIN_SLUGS).toHaveLength(7);
    for (const slug of CHAIN_SLUGS) expect(slugOf(chainIdOf(slug))).toBe(slug);
  });

  it('names a few chains as the public links do', () => {
    expect(chainIdOf('robinhood')).toBe('eip155:4663');
    expect(slugOf('eip155:8453')).toBe('base');
    expect(slugOf('solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp')).toBe('solana');
  });

  it('knows no chain it does not serve', () => {
    expect(slugOf('eip155:10')).toBeUndefined();
    expect(slugOf('base')).toBeUndefined();
  });
});
