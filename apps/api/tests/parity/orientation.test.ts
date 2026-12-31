import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createTestDatabase } from '@invictus/db/tests';
import { expect, inject, it } from 'vitest';
import { askRust, startRust } from './servers.ts';

const cards = readFileSync(new URL('../../../worker/rust/src/intake/market/cards.sql', import.meta.url), 'utf8');
const path = `/v1/pools/base/uniswap/v2/base/0x${'40'.repeat(20)}`;
const quote = { address: `0x${'01'.repeat(20)}`, symbol: 'ONE', decimals: 6 };
const base = { address: `0x${'fe'.repeat(20)}`, symbol: 'USDC', decimals: 9 };
const price = (whole: string) => `${whole}.000000000000000000`;

it.each([
  { first: quote, second: base },
  { first: base, second: quote },
])(
  'keeps the same market and swap sides when $first.symbol was encountered first',
  async ({ first, second }) => {
    const db = await createTestDatabase(inject('databaseUrl'));
    const owner = db.pool();
    const server = await startRust(db.url);
    try {
      await owner.query(`
      INSERT INTO network.chains(chain_no,caip2,slug,vm,name,confirmations,reorg_window,sign_window_ms,enabled)
        VALUES(1,'eip155:8453','base','evm','Base',1,64,20000,true);
      INSERT INTO dex.protocols(slug,name) VALUES('uniswap','Uniswap');
      INSERT INTO dex.variants(protocol_id,slug,vm,family,pool_model,position_model,fee_kind,fees_accrue)
        VALUES(1,'v2','evm','reserve','contract','lp_token','fixed','in_reserves');
      INSERT INTO dex.deployments(chain_no,vm,variant_id,slug,official_source) VALUES(1,'evm',1,'base','test');
      INSERT INTO dex.contracts(deployment_id,role,vm,address) VALUES(1,'factory','evm',decode(repeat('55',20),'hex'))`);
      for (const token of [first, second]) {
        await owner.query(
          `INSERT INTO asset.tokens(chain_no,vm,standard,address,decimals,symbol,name,fee_category,fee_category_at)
         VALUES(1,'evm','erc20',decode($1,'hex'),$2,$3,$3,'high',now())`,
          [token.address.slice(2), token.decimals, token.symbol],
        );
      }
      const crate = ['--locked', '-p', 'invictus-indexer', '--features', 'live-store'];
      execFileSync('cargo', ['test', ...crate, '--test', 'orientation', '--', '--ignored', '--exact', 'discover'], {
        env: { ...process.env, INDEXER_TEST_CONTAINER: db.url },
        stdio: 'inherit',
      });
      const stored = () =>
        owner.query(`SELECT t0.symbol AS token0, t1.symbol AS token1, q.symbol AS quote,
        x.reason, x.confidence, x.registry_version, x.decided_at
        FROM market.pools p JOIN market.pairs x USING(pair_id)
        JOIN asset.tokens t0 ON t0.token_id=p.token0_id JOIN asset.tokens t1 ON t1.token_id=p.token1_id
        JOIN asset.tokens q ON q.token_id=x.quote_token_id`);
      const before = (await stored()).rows;
      expect(before).toMatchObject([
        {
          token0: 'ONE',
          token1: 'USDC',
          quote: 'ONE',
          reason: 'address_order',
          confidence: 'low',
          registry_version: 0,
        },
      ]);
      await owner.query(`
      INSERT INTO market.pool_state(pool_id,block_number,block_time,reserve0,reserve1,fee_ppb)
        SELECT pool_id,10,now(),500000000,2000000000,fee_ppb FROM market.pools;
      INSERT INTO market.candles_ltf(pool_id,resolution,bucket,basis,coverage,open,high,low,close,volume0,volume1,
        token0_open_usd,token0_high_usd,token0_low_usd,token0_close_usd,
        token1_open_usd,token1_high_usd,token1_low_usd,token1_close_usd,usd_coverage,trades)
        VALUES(1,'1m',date_trunc('minute',now())-interval '1 minute','swap','complete',0.004,0.008,0.002,0.004,5,6,
          5,5,5,5,1250,2500,625,1250,'complete',3);
      INSERT INTO market.candle_coverage(pool_id,resolution,starts_at,ends_at,basis,source)
        VALUES(1,'1m',date_trunc('minute',now())-interval '1 minute',date_trunc('minute',now()),'swap','indexer')`);
      await db.pool({ options: '-c role=worker' }).query(cards, [[1]]);
      const read = async (url: string) => {
        const answer = await askRust(server.port, url);
        expect(answer, url).toMatchObject({ status: 200 });
        return answer.body;
      };
      expect(await read('/v1/pools')).toMatchObject({ items: [{ base, quote }] });
      expect(await read(path)).toMatchObject({
        pool: { base, quote },
        orientation: { reason: 'address order, low confidence' },
        poolPrice: { value: price('250') },
        trust: { base: 'unknown', quote: 'unknown' },
        reserves: { base: { value: '2000000000' }, quote: { value: '500000000' } },
      });
      expect(await read(`${path}/depth`)).toMatchObject({ price: price('250') });
      const sell = (side: string) => read(`${path}/swap-quote?amount=1000000&sell=${side}`);
      const sellingBase = { pays: { token: base, units: '1000000' }, receives: { token: quote, units: '249125' } };
      expect(await sell('base')).toMatchObject(sellingBase);
      for (const [unit, symbol, open, high, low] of [
        ['quote', 'ONE', '250', '500', '125'],
        ['usd', 'USD', '1250', '2500', '625'],
      ] as const) {
        expect(await read(`${path}/candles?interval=1m&unit=${unit}`)).toMatchObject({
          subject: { base: 'USDC', quote: symbol },
          items: expect.arrayContaining([
            expect.objectContaining({
              kind: 'traded',
              open: price(open),
              high: price(high),
              low: price(low),
              close: price(open),
            }),
          ]),
        });
      }
      expect(await sell('base')).toMatchObject(sellingBase);
      expect(await sell('quote')).toMatchObject({
        pays: { token: quote, units: '1000000' },
        receives: { token: base, units: '3980063' },
      });
      expect((await stored()).rows).toEqual(before);
    } finally {
      await server.stop();
      await db.drop();
    }
  },
  180_000,
);
