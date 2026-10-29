import { describe, expect, it } from 'vitest';
import { TOKEN_LIST_LIMIT, tokenListSchema, tokenLookupSchema } from './market.ts';

const token = {
  chain: 'eip155:8453',
  address: null,
  symbol: 'ETH',
  name: 'Ether',
  logo: null,
  decimals: 18,
  tier: 'native',
  priceUsd: { status: 'unavailable', reason: 'no USD price' },
};
const list = { chain: token.chain, tokens: [token], asOf: 1 };

describe('token list', () => {
  it('requires every token to belong to the response chain', () => {
    expect(tokenListSchema.safeParse(list).success).toBe(true);
    expect(tokenListSchema.safeParse({ ...list, tokens: [] }).success).toBe(true);
    const foreign = { ...token, chain: 'eip155:1' };
    for (const tokens of [[foreign], [token, foreign], [foreign, token]])
      expect(tokenListSchema.safeParse({ ...list, tokens }).success).toBe(false);
  });

  it('preserves the size limit and token validation', () => {
    expect(tokenListSchema.safeParse({ ...list, tokens: Array(TOKEN_LIST_LIMIT).fill(token) }).success).toBe(true);
    expect(tokenListSchema.safeParse({ ...list, tokens: Array(TOKEN_LIST_LIMIT + 1).fill(token) }).success).toBe(false);
    for (const invalid of [
      { ...token, decimals: -1 },
      { ...token, tier: 'untrusted' },
    ])
      expect(tokenListSchema.safeParse({ ...list, tokens: [invalid] }).success).toBe(false);
  });
});

describe('token lookup', () => {
  const { tier: _, priceUsd, ...ref } = token;
  const found = {
    token: { ...ref, address: `0x${'7'.repeat(40)}` },
    tier: null,
    security: { status: 'unavailable', reason: 'no answer' },
    priceUsd,
    asOf: 1,
  };

  it('says whether a token is on the verified registry, by its tier or null', () => {
    expect(tokenLookupSchema.safeParse(found).success).toBe(true);
    expect(tokenLookupSchema.safeParse({ ...found, tier: 'trusted' }).success).toBe(true);
    expect(tokenLookupSchema.safeParse({ ...found, tier: 'unverified' }).success).toBe(false);
    const { security: __, ...unchecked } = found;
    expect(tokenLookupSchema.safeParse(unchecked).success).toBe(false);
  });
});
