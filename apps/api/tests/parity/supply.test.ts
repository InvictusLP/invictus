import { readFileSync } from 'node:fs';
import { createTestDatabase } from '@invictus/db/tests';
import { poolDetailSchema, poolPageSchema, poolStatsSchema } from '@invictus/schemas';
import { Redis } from 'ioredis';
import { expect, inject, it } from 'vitest';
import { seed } from './seed.ts';
import { askRust, askTypeScript, startRust, startTypeScript } from './servers.ts';

const cards = readFileSync(new URL('../../../worker/rust/src/intake/market/cards.sql', import.meta.url), 'utf8');
const address = (id: number) => `0x${id.toString(16).padStart(40, '0')}`;
const path = (id: number) => `/v1/pools/base/uniswap/v3/base/${address(id)}`;

it('serves the whole ranked page and dates each pool figure by its own evidence', async () => {
  const db = await createTestDatabase(inject('databaseUrl'));
  const owner = db.pool();
  const worker = db.pool({ options: '-c role=worker' });
  const redis = new Redis(inject('redisUrl'));
  const app = await startTypeScript(db.pool({ options: '-c role=api' }), redis);
  const rust = await startRust(db.url);
  try {
    await seed(owner);
    const both = async (url: string) => {
      const [ts, rs] = await Promise.all([askTypeScript(app, url), askRust(rust.port, url)]);
      expect([ts.status, rs.status], url).toEqual([200, 200]);
      expect(ts.body, url).toEqual(rs.body);
      return ts.body;
    };
    const detail = async (id: number) => poolDetailSchema.parse(await both(path(id)));
    const unavailable = { status: 'unavailable', reason: 'circulating supply is not reviewed yet' };
    await owner.query('DELETE FROM asset.supply_snapshots WHERE token_id=3');
    expect((await detail(1)).supply.circulating).toEqual(unavailable);
    await owner.query(`
      INSERT INTO asset.supply_snapshots(token_id,observed_at,valid_until,block_number,total_supply,method,review_id,excluded,circulating)
        VALUES (3,now()-interval '30 minutes',now()+interval '6 hours',90,1000000,'erc20_total_supply',1,100000,900000)`);
    expect((await detail(2)).supply.circulating).toMatchObject({ status: 'exact', value: '900000' });
    await owner.query(`
      INSERT INTO asset.supply_snapshots(token_id,observed_at,valid_until,block_number,total_supply,method)
        VALUES (3,now(),now()+interval '12 hours',91,1000000,'erc20_total_supply')`);
    expect((await detail(3)).supply.circulating).toEqual(unavailable);
    const priceAt = Math.floor(Date.now() / 1000) - 3600;
    await owner.query(`
      UPDATE asset.tokens SET decimals=36 WHERE token_id=3;
      UPDATE asset.prices SET observed_at=to_timestamp(${priceAt}),price_usd=1.123456789012345678901234567890123456,
        total_supply=1e43::numeric+1,review_id=NULL,circulating_supply=NULL WHERE token_id=3;
      INSERT INTO asset.supply_due(token_id,chain_no,observed_at,valid_until,block_number)
        VALUES(3,1,now(),now()+interval '12 hours',92);
      UPDATE market.pool_cards SET market_cap_usd=5,circulating_pct=90,sources='{"exclusions":"v1"}' WHERE pool_id=4`);
    await worker.query(cards, [[4]]);
    const stale = (await detail(4)).pool;
    expect(stale.priceUsd).toMatchObject({ status: 'stale', observedAt: priceAt });
    expect(stale.fdvUsd).toEqual({
      status: 'stale',
      observedAt: priceAt,
      value: '11234567.890123456789012345678901234560000001',
    });
    expect(stale.sources.supply.exclusions).toBeNull();
    expect(stale.marketCapUsd).toEqual(unavailable);
    expect(stale.circulatingPercent).toEqual(unavailable);
    await owner.query(
      'UPDATE asset.prices SET observed_at=now(),total_supply=1e77::numeric,price_usd=1e41::numeric WHERE token_id=3',
    );
    await worker.query(cards, [[5]]);
    const page = poolPageSchema.parse(await both('/v1/pools?sort=fdv&limit=100'));
    expect(page.items.length).toBeGreaterThan(5);
    const item = (id: number) => page.items.find((row) => row.identity.poolKey.value === address(id));
    expect(item(4)?.fdvUsd).toEqual(stale.fdvUsd);
    expect(item(5)?.fdvUsd).toEqual({ status: 'unavailable', reason: 'valuation outside the supported precision' });
    await owner.query(
      `UPDATE market.pool_cards SET sources=jsonb_build_object('price_at',${priceAt + 3600},'supply_until',${priceAt}) WHERE pool_id=6`,
    );
    const ranked = poolPageSchema.parse(await both('/v1/pools?sort=fdv&limit=100')).items;
    const figures = ranked.map((row) => row.fdvUsd.status);
    expect(figures).toEqual([
      ...figures.filter((s) => s !== 'unavailable'),
      ...figures.filter((s) => s === 'unavailable'),
    ]);
    expect((await detail(6)).pool.fdvUsd).toMatchObject({ status: 'stale', observedAt: priceAt + 3600 });

    const startsAt = Math.floor(Date.now() / 60000) * 60 - 300;
    const endsAt = startsAt + 270;
    await owner.query(
      `UPDATE market.pool_windows SET sources=jsonb_build_object('starts_at',to_timestamp($1::bigint)),
      as_of=to_timestamp($2::bigint) WHERE pool_id=10 AND timeframe='5m'`,
      [startsAt, endsAt],
    );
    const stats = poolStatsSchema.parse(await both(`${path(10)}/stats`));
    expect(stats.windows[0]?.minuteWindow).toEqual({ startsAt, endsAt });
    expect(stats.windows[1]).not.toHaveProperty('minuteWindow');
    const five = poolPageSchema.parse(await both('/v1/pools?timeframe=5m&limit=100'));
    expect(five.items.find((row) => row.identity.poolKey.value === address(10))?.minuteWindow).toEqual({
      startsAt,
      endsAt,
    });
  } finally {
    await rust.stop();
    await app.close();
    redis.disconnect();
    await db.drop();
  }
});
