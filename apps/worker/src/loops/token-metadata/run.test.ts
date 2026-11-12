import type { Member, MemberResult } from '@invictus/chains';
import type { TokenFacts, TokenWithoutDecimals } from '@invictus/db';
import { encodeAbiParameters, type Hex } from 'viem';
import { describe, expect, it } from 'vitest';
import { readTokenMetadataOnce, type TokenMetadataDeps } from './run.ts';

const word = (n: number): Hex => `0x${n.toString(16).padStart(64, '0')}`;
const text = (value: string): Hex => encodeAbiParameters([{ type: 'string' }], [value]);
const token = (id: number): TokenWithoutDecimals => ({
  token_id: String(id),
  address: id.toString(16).padStart(40, '0'),
});

/** A chain where every token answers 6 decimals and its own name, except the ones in `broken`. */
const fake = (ids: number[], broken: Set<number> = new Set()) => {
  const calls: number[] = [];
  const written: TokenFacts[] = [];
  const deps = (over: Partial<TokenMetadataDeps> = {}): TokenMetadataDeps => ({
    chain: 'eip155:8453',
    settings: { batch: 10, max_attempts: 2, max_members: 6 },
    cursor: '0',
    failures: new Map(),
    next: async (after, limit) =>
      ids
        .filter((id) => id > Number(after))
        .slice(0, limit)
        .map(token),
    read: async (members: readonly Member[]) => {
      calls.push(members.length);
      return members.map((member, at): MemberResult => {
        const id = Number.parseInt(member.target.slice(2), 16);
        if (broken.has(id)) return { ok: false };
        return { ok: true, data: at % 3 === 0 ? word(6) : text(at % 3 === 1 ? `T${id}` : `Token ${id}`) };
      });
    },
    write: async (facts) => {
      written.push(...facts);
      return facts.length;
    },
    ...over,
  });
  return { calls, written, deps };
};

describe('reading the metadata of tokens', () => {
  it('reads a page in Multicalls no larger than the limit and stores each answer', async () => {
    const chain = fake([1, 2, 3, 4, 5]);
    const report = await readTokenMetadataOnce(chain.deps());
    expect(chain.calls).toEqual([6, 6, 3]); // 2 tokens per call at 3 members each
    expect(chain.written.map((f) => [f.tokenId, f.decimals, f.symbol])).toEqual([
      ['1', 6, 'T1'],
      ['2', 6, 'T2'],
      ['3', 6, 'T3'],
      ['4', 6, 'T4'],
      ['5', 6, 'T5'],
    ]);
    expect(report).toEqual({ chain: 'eip155:8453', taken: 5, stored: 5, unreadable: 0, cursor: '5' });
  });

  it('counts a token that did not answer and leaves it once it failed max_attempts times', async () => {
    const chain = fake([1, 2], new Set([2]));
    const failures = new Map<string, number>();
    const first = await readTokenMetadataOnce(chain.deps({ failures }));
    expect(first).toMatchObject({ stored: 1, unreadable: 1 });
    await readTokenMetadataOnce(chain.deps({ failures }));
    expect(failures.get('2')).toBe(2);
    const third = await readTokenMetadataOnce(chain.deps({ failures }));
    expect(third).toMatchObject({ taken: 1, unreadable: 0 });
    expect(chain.written.filter((f) => f.tokenId === '2')).toEqual([]);
  });

  it('moves the cursor on past tokens it skips, and starts over when nothing is left', async () => {
    const chain = fake([1, 2, 3]);
    const failures = new Map([
      ['1', 9],
      ['2', 9],
      ['3', 9],
    ]);
    const skipped = await readTokenMetadataOnce(chain.deps({ failures }));
    expect(skipped).toMatchObject({ taken: 0, cursor: '3' });
    expect(await readTokenMetadataOnce(chain.deps({ failures, cursor: '3' }))).toMatchObject({ taken: 0, cursor: '0' });
    expect(chain.calls).toEqual([]);
  });

  it('writes nothing and reads nothing when no token lacks decimals', async () => {
    const chain = fake([]);
    expect(await readTokenMetadataOnce(chain.deps())).toEqual({
      chain: 'eip155:8453',
      taken: 0,
      stored: 0,
      unreadable: 0,
      cursor: '0',
    });
    expect(chain.calls).toEqual([]);
  });
});
