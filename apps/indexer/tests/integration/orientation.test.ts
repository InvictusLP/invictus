import { createRatio, createTokenIdentity } from '@invictus/core';
import { orient } from '@invictus/data';
import { type NewPool, registerPools } from '@invictus/db';
import { base58, fromBase58 } from '@invictus/protocols';
import { sql } from 'kysely';
import { expect, inject, it } from 'vitest';
import { CHAIN_NO, createTestDatabase } from './database.ts';

const address = (byte: number) => Buffer.alloc(20, byte);
const pool = (ref: number, token0: Buffer | null, token1: Buffer | null): NewPool => ({
  deploymentId: 1,
  variantId: 1,
  family: 'tick',
  poolModel: 'contract',
  ref: address(ref),
  token0,
  token1,
  standard0: token0 && 'erc20',
  standard1: token1 && 'erc20',
  feePpb: '3000000',
  tickSpacing: 60,
  binStep: null,
  hook: null,
  block: '1',
  time: new Date('2026-01-01T00:00:00Z'),
});

it('ranks only the resolved members, reports the deciding field and leaves existing decisions locked', async () => {
  const db = await createTestDatabase(inject('databaseUrl'), []);
  try {
    await sql`
      INSERT INTO asset.tokens(chain_no,vm,standard,address) VALUES
        (${CHAIN_NO},'evm','native',null),(${CHAIN_NO},'evm','erc20',${address(2)}),
        (${CHAIN_NO},'evm','erc20',${address(3)}),(${CHAIN_NO},'evm','erc20',${address(5)}),
        (${CHAIN_NO},'evm','erc20',${address(4)})`.execute(db.owner);
    await sql`UPDATE asset.tokens SET equivalent_id=(SELECT token_id FROM asset.tokens WHERE standard='native'),
      equivalence='wrapper' WHERE address=${address(2)}`.execute(db.owner);
    await sql`INSERT INTO asset.anchors(token_id,tier,rank,registry_version)
      SELECT token_id,CASE WHEN standard='native' THEN 'native' ELSE 'stable' END,
        CASE WHEN address=${address(3)} THEN 2 ELSE 1 END,9 FROM asset.tokens`.execute(db.owner);
    const pools = [
      pool(1, address(1), address(2)),
      pool(2, address(3), address(2)),
      pool(3, address(3), address(4)),
      pool(4, address(5), address(4)),
      pool(5, address(1), null),
      pool(6, address(2), null),
      pool(7, address(4), address(4)),
      pool(8, address(0x11), address(0x22)),
    ];
    const register = (rows: NewPool[]) => registerPools(db.indexer, CHAIN_NO, 'evm', rows);
    expect(await register(pools)).toEqual({ inserted: 6, unpairable: [5, 6] });
    const read = async () =>
      (
        await sql<{ pair_id: string }>`
      SELECT get_byte(p.pool_ref,0) AS pool, get_byte(q.address,0) AS quote, x.reason, x.confidence, x.registry_version,
        x.pair_id,x.decided_at FROM market.pools p JOIN market.pairs x USING(pair_id)
        JOIN asset.tokens q ON q.token_id=x.quote_token_id ORDER BY pool`.execute(db.owner)
      ).rows;
    const before = await read();
    const tier = { reason: 'anchor_tier', confidence: 'high', registry_version: 9 };
    expect(before).toMatchObject([
      { pool: 1, quote: null, ...tier },
      { pool: 2, quote: 3, ...tier },
      { pool: 3, quote: 4, ...tier, reason: 'anchor_rank' },
      { pool: 4, quote: 4, reason: 'address_order', confidence: 'low', registry_version: 9 },
      { pool: 5, quote: null, ...tier },
      { pool: 8, quote: 0x22, reason: 'address_order', confidence: 'high', registry_version: 1 },
    ]);
    expect(before[0]?.pair_id).toBe(before[4]?.pair_id);
    await sql`INSERT INTO asset.anchors(token_id,tier,rank,registry_version)
      SELECT token_id,'stable',0,10 FROM asset.tokens WHERE address=${address(1)}`.execute(db.owner);
    expect(await register(pools)).toEqual({ inserted: 0, unpairable: [5, 6] });
    expect(await read()).toEqual(before);
    expect((await sql`SELECT * FROM market.orientation_changes`.execute(db.owner)).rows).toEqual([]);
    expect(await register([pool(9, address(1), address(4))])).toMatchObject({ inserted: 1 });
    expect((await read()).at(-1)).toMatchObject({ quote: 1, reason: 'anchor_rank', registry_version: 10 });
  } finally {
    await db.close();
  }
});

it.each([false, true])(
  'orders Solana mints by decoded address, preserving case (reversed first pool: %s)',
  async (reverse) => {
    const db = await createTestDatabase(inject('databaseUrl'), []);
    const chain = 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp';
    try {
      await sql`INSERT INTO network.chains(chain_no,caip2,slug,vm,name,confirmations,reorg_window,sign_window_ms)
      VALUES(8,${chain},'solana','svm','Solana',1,1,1000)`.execute(db.owner);
      await sql`INSERT INTO dex.variants(protocol_id,slug,vm,family,pool_model,position_model,fee_kind,fees_accrue)
      VALUES(1,'test','svm','reserve','account','lp_token','fixed','in_reserves')`.execute(db.owner);
      await sql`INSERT INTO dex.deployments(chain_no,vm,variant_id,slug,official_source)
      VALUES(8,'svm',3,'test','test')`.execute(db.owner);
      const candidate = (address: Buffer) => ({
        token: createTokenIdentity({ kind: 'mint', chain, value: base58(address) }),
        anchor: null,
        hopDistance: null,
        liquidityUsd: createRatio(0n, 1n),
        activePools: 0,
      });
      const mint = (letter: string) =>
        Buffer.from(fromBase58(`ws91DX9HBAAxGW77BZs5FogRDwpRtcUpiLBpKdPTfW${letter}`) as Uint8Array);
      const svm = (ref: number, token0: Buffer, token1: Buffer): NewPool => ({
        ...pool(ref, token0, token1),
        ref: Buffer.alloc(32, ref),
        deploymentId: 3,
        variantId: 3,
        family: 'reserve',
        poolModel: 'account',
        tickSpacing: null,
        standard0: 'spl',
        standard1: 'spl',
      });
      for (const [ref, a, b] of [
        [1, mint('A'), mint('a')],
        [3, Buffer.alloc(32, 14), Buffer.alloc(32, 15)],
      ] as const) {
        const [first, second] = reverse ? [b, a] : [a, b];
        const expected = orient(candidate(first), candidate(second));
        expect(expected.quote.value).toBe(base58(a));
        await registerPools(db.indexer, 8, 'svm', [svm(ref, first, second), svm(ref + 1, second, first)]);
        const { rows } = await sql<{ quote: Buffer; token0: Buffer; reason: string }>`
        SELECT q.address AS quote,t.address AS token0,x.reason FROM market.pools p JOIN market.pairs x USING(pair_id)
        JOIN asset.tokens q ON q.token_id=x.quote_token_id JOIN asset.tokens t ON t.token_id=p.token0_id
        WHERE get_byte(p.pool_ref,0)>=${ref} ORDER BY p.pool_ref`.execute(db.owner);
        expect(rows.map((r) => r.token0)).toEqual([first, second]);
        for (const row of rows) {
          expect(base58(row.quote)).toBe(expected.quote.value);
          expect(row.reason).toBe(expected.reason);
        }
      }
    } finally {
      await db.close();
    }
  },
);
