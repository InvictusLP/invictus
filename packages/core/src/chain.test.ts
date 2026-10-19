import { describe, expect, it } from 'vitest';
import { CHAINS, chainNamespace, parseChainId } from './chain.ts';

describe('chains (ADR-0084)', () => {
  it('names the seven supported chains by CAIP-2', () => {
    expect(Object.values(CHAINS)).toEqual([
      'eip155:1',
      'eip155:56',
      'eip155:8453',
      'eip155:4663',
      'eip155:5042',
      'eip155:999',
      'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp',
    ]);
  });

  it('reads the namespace that decides how a chain is read', () => {
    expect(chainNamespace(CHAINS.robinhood)).toBe('eip155');
    expect(chainNamespace(CHAINS.solana)).toBe('solana');
  });

  it('refuses ids that are not CAIP-2', () => {
    for (const text of ['4663', 'eip155', 'EIP155:1', 'eip155:', ':1', 'eip155:1:2', 'ab:1']) {
      expect(() => parseChainId(text), text).toThrow(SyntaxError);
    }
  });
});
