import type { TokenMetadata } from '@invictus/chains';
import type { TokenFacts, TokenWithoutDecimals } from '@invictus/db';
import { describe, expect, it } from 'vitest';
import { readTokenMetadataOnce, type TokenMetadataDeps } from './run.ts';

const token = (id: number): TokenWithoutDecimals => ({
  token_id: String(id),
  address: id.toString(16).padStart(40, '0'),
});

/** A chain where every token answers 6 decimals and its own symbol, except the ones in `broken`, which answer nothing. */
const fake = (ids: number[], broken: Set<number> = new Set(), decimals = 6) => {
  const asked: string[][] = [];
  const written: TokenFacts[] = [];
  const deps = (over: Partial<TokenMetadataDeps> = {}): TokenMetadataDeps => ({
    chain: 'eip155:8453',
    settings: { batch: 10, max_attempts: 2 },
    cursor: '0',
    failures: new Map(),
    next: async (after, limit) =>
      ids
        .filter((id) => id > Number(after))
        .slice(0, limit)
        .map(token),
    read: async (addresses): Promise<TokenMetadata[]> => {
      asked.push([...addresses]);
      return addresses.map((address) => {
        const id = Number.parseInt(address.slice(2), 16);
        return broken.has(id) ? {} : { decimals, symbol: `T${id}`, name: `Token ${id}` };
      });
    },
    write: async (facts) => {
      written.push(...facts);
      return facts.length;
    },
    ...over,
  });
  return { asked, written, deps };
};

describe('reading the metadata of tokens', () => {
  it('reads a page in one call and stores each answer', async () => {
    const chain = fake([1, 2, 3]);
    const report = await readTokenMetadataOnce(chain.deps());
    expect(chain.asked).toEqual([[1, 2, 3].map((id) => `0x${id.toString(16).padStart(40, '0')}`)]);
    expect(chain.written).toEqual([
      { tokenId: '1', decimals: 6, symbol: 'T1', name: 'Token 1' },
      { tokenId: '2', decimals: 6, symbol: 'T2', name: 'Token 2' },
      { tokenId: '3', decimals: 6, symbol: 'T3', name: 'Token 3' },
    ]);
    expect(report).toEqual({ chain: 'eip155:8453', taken: 3, stored: 3, unreadable: 0, cursor: '3' });
  });

  it('keeps decimals alone when a token gives no symbol or name', async () => {
    const chain = fake([1]);
    await readTokenMetadataOnce(chain.deps({ read: async () => [{ decimals: 18 }] }));
    expect(chain.written).toEqual([{ tokenId: '1', decimals: 18, symbol: null, name: null }]);
  });

  it('counts a token without valid decimals and leaves it once it failed max_attempts times', async () => {
    const chain = fake([1, 2], new Set([2]));
    const failures = new Map<string, number>();
    expect(await readTokenMetadataOnce(chain.deps({ failures }))).toMatchObject({ stored: 1, unreadable: 1 });
    await readTokenMetadataOnce(chain.deps({ failures }));
    expect(failures.get('2')).toBe(2);
    expect(await readTokenMetadataOnce(chain.deps({ failures }))).toMatchObject({ taken: 1, unreadable: 0 });
    expect(chain.written.filter((f) => f.tokenId === '2')).toEqual([]);
  });

  it('refuses decimals above what the column holds', async () => {
    const chain = fake([1], new Set(), 37);
    expect(await readTokenMetadataOnce(chain.deps())).toMatchObject({ stored: 0, unreadable: 1 });
    expect(await readTokenMetadataOnce(fake([1], new Set(), 36).deps())).toMatchObject({ stored: 1 });
  });

  it('moves the cursor on past tokens it skips, and starts over when nothing is left', async () => {
    const chain = fake([1, 2, 3]);
    const failures = new Map([
      ['1', 9],
      ['2', 9],
      ['3', 9],
    ]);
    expect(await readTokenMetadataOnce(chain.deps({ failures }))).toMatchObject({ taken: 0, cursor: '3' });
    expect(await readTokenMetadataOnce(chain.deps({ failures, cursor: '3' }))).toMatchObject({ taken: 0, cursor: '0' });
    expect(chain.asked).toEqual([]);
  });
});
