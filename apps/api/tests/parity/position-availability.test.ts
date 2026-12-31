import { createTestDatabase, type TestDatabase } from '@invictus/db/tests';
import { systemClock } from '@invictus/observability';
import { Redis } from 'ioredis';
import type pg from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, inject, it, vi } from 'vitest';
import { webOrigin } from '../fakes/services.ts';
import { EMPTY, FULL, OTHER, seed, tokenHash } from './seed.ts';
import {
  type Ask,
  agreed,
  askRust,
  askTypeScript,
  cookie,
  signIn,
  startRust,
  startTypeScript,
  type Vendor,
} from './servers.ts';

/** The second wallet of the full account: it holds some of its positions, the first one holds others. */
const SECOND = '0190a0b0-0000-7000-8000-0000000000a4';
const ADDRESS = `0x${'a4'.repeat(20)}`;

let database: TestDatabase;
let owner: pg.Pool;
let redis: Redis;
let app: Awaited<ReturnType<typeof startTypeScript>>;
let rust: Awaited<ReturnType<typeof startRust>>;

beforeAll(async () => {
  database = await createTestDatabase(inject('databaseUrl'));
  owner = database.pool();
  await seed(owner);
  redis = new Redis(inject('redisUrl'), { db: 4 });
  await signIn(
    owner,
    redis,
    { [tokenHash('full')]: FULL, [tokenHash('empty')]: EMPTY, [tokenHash('other')]: OTHER },
    EMPTY,
  );
  const { rows } = await owner
    .query<{ user: string }>(
      `UPDATE wallet.wallets SET privy_wallet_id = 'pw-second' WHERE id = '${SECOND}';
     UPDATE users.principals SET privy_user_id = coalesce(privy_user_id, 'full-user') WHERE id = '${FULL}'`,
    )
    .then(() => owner.query(`SELECT privy_user_id AS user FROM users.principals WHERE id = '${FULL}'`));
  const keys = ['pw-second', 'pw-second-again'];
  const vendor: Vendor = {
    logins: {},
    wallets: {
      [rows[0]?.user ?? '']: keys.map((id) => ({ id, family: 'evm', address: ADDRESS, origin: 'created' })),
    },
  };
  app = await startTypeScript(database.pool({ options: '-c role=api' }), redis, vendor);
  rust = await startRust(database.url, vendor);
});

afterAll(async () => {
  await rust?.stop();
  await app?.close();
  redis?.disconnect();
  await database?.drop();
});

/** Rust reads system time in whole seconds. Only a read bracketed by the same second fixes the fixture clock.
 * Resample once on a clock boundary, never on a difference between answers. */
async function pairedRead(path: string, ask: Ask) {
  for (let sample = 0; sample < 2; sample++) {
    const at = Date.now();
    const rs = await askRust(rust.port, path, ask);
    if (Math.floor(at / 1000) !== Math.floor(Date.now() / 1000)) continue;
    const clock = vi.spyOn(systemClock, 'now').mockReturnValue(at);
    try {
      const ts = await askTypeScript(app, path, ask);
      return { ts, rs };
    } finally {
      clock.mockRestore();
    }
  }
  throw new Error(`Could not establish a shared fixture second for ${path}`);
}

async function read(path: string, status: number, account = 'full') {
  const { ts, rs } = await pairedRead(path, { headers: cookie(account) });
  for (const answer of [ts, rs]) expect(answer.status, path).toBe(status);
  expect(agreed(rs), path).toEqual(agreed(ts));
  if (status === 503) {
    expect(rs.headers['cache-control']).toBe('no-store');
    expect(rs.body).toEqual({
      type: 'about:blank',
      title: 'Data unavailable',
      status,
      code: 'unavailable',
      instance: expect.stringMatching(/^urn:trace:/),
    });
  }
  return rs.body;
}

const first = '/v1/me/positions?limit=1';
const summary = '/v1/me/portfolio/summary';

async function restore() {
  await owner.query(`UPDATE portfolio.holdings SET status = 'open', closed_at = NULL WHERE position_id = 2;
    UPDATE market.positions SET status = 'closed', closed_at = now() WHERE position_id > 60;
    UPDATE market.positions p SET owner = w.address, status = 'open', closed_at = NULL, pool_id = 3, range_upper = -379880
    FROM portfolio.holdings h JOIN wallet.wallets w ON w.id = h.wallet_id
    WHERE p.position_id = h.position_id AND p.position_id = 2`);
}
beforeEach(restore);

type List = { positions: { id: string }[]; nextCursor: string | null; pending: number };
type Summary = { pending: number; activeRanges: number | null; health: Record<string, { positions: number | null }> };
const all = '/v1/me/positions?limit=100';
const list = async () => (await read(all, 200)) as List;
const unread = { status: 'unavailable', reason: "a position can't be confirmed yet" };
const unknown = { positions: null, valueUsd: unread, percent: null };
const withheld = {
  activeLiquidityUsd: unread,
  totalPnlUsd: unread,
  totalReturnPercent: unread,
  unclaimedFeesUsd: unread,
  activeRanges: null,
  unclaimed: { positions: null, largest: null },
  allocation: { chain: [], protocol: [], token: [] },
  health: { inRange: unknown, nearEdge: unknown, outOfRange: unknown },
};
const VALUATION = `DELETE FROM portfolio.valuations va USING portfolio.holdings h
  WHERE h.id = va.holding_id AND h.position_id`;

/** Every row of `whole` but `rows` of them is still there as it was, and the rest is a count alone. */
async function expectPending(pending: number, whole: List, rows = pending) {
  const page = await list();
  expect(page.pending).toBe(pending);
  expect(page.positions).toHaveLength(whole.positions.length - rows);
  expect(whole.positions).toEqual(expect.arrayContaining(page.positions));
  expect(Object.keys(page).sort()).toEqual(['asOf', 'nextCursor', 'pending', 'positions']);
  expect(await read(summary, 200)).toMatchObject({ pending, ...withheld });
  return page;
}

describe('a position still being read', () => {
  let kept: { valuations: unknown; tokens: unknown };
  beforeAll(async () => {
    kept = (
      await owner.query(`SELECT (SELECT json_agg(v) FROM portfolio.valuations v) AS valuations,
        (SELECT json_agg(t) FROM asset.tokens t) AS tokens`)
    ).rows[0];
  });
  afterEach(async () => {
    await owner.query('UPDATE market.positions SET liquidity = 1002 WHERE position_id = 2');
    await owner.query(
      `INSERT INTO portfolio.valuations SELECT * FROM json_populate_recordset(NULL::portfolio.valuations, $1)
       ON CONFLICT DO NOTHING`,
      [JSON.stringify(kept.valuations)],
    );
    await owner.query(
      `UPDATE asset.tokens t SET name = k.name FROM json_populate_recordset(NULL::asset.tokens, $1) k
       WHERE k.token_id = t.token_id AND t.name IS DISTINCT FROM k.name`,
      [JSON.stringify(kept.tokens)],
    );
  });

  it.each([
    ['no valuation', `${VALUATION} = 2`],
    ['no history', "UPDATE portfolio.holdings SET status = 'closed', closed_at = now() WHERE position_id = 2"],
    ['no liquidity', 'UPDATE market.positions SET liquidity = NULL WHERE position_id = 2'],
    [
      'an unnamed pool',
      'UPDATE market.positions SET pool_id = (SELECT pool_id FROM market.positions WHERE position_id = 7) WHERE position_id = 2',
    ],
  ])('keeps the valued ones and counts the one with %s, then lists it once it is read', async (_, change) => {
    const [whole, totals] = [await list(), await read(summary, 200)];
    expect(whole.pending).toBe(0);
    await owner.query(change);
    const page = await expectPending(1, whole);
    expect(whole.positions.filter(({ id }) => !page.positions.some((row) => row.id === id))).toHaveLength(1);
    expect(await read(`${summary}?chain=base`, 200)).toMatchObject({ pending: 1 });
    expect(await read(`${summary}?chain=solana`, 200)).toMatchObject({ pending: 0 });
    expect(await read(all, 200, 'empty')).toMatchObject({ positions: [], pending: 0 });
    await restore();
    await owner.query('UPDATE market.positions SET liquidity = 1002 WHERE position_id = 2');
    await owner.query(
      `INSERT INTO portfolio.valuations SELECT * FROM json_populate_recordset(NULL::portfolio.valuations, $1)
       ON CONFLICT DO NOTHING`,
      [JSON.stringify(kept.valuations)],
    );
    expect(await list()).toEqual(whole);
    expect(await read(summary, 200)).toEqual(totals);
  });

  it('counts a position whose token has no name', async () => {
    const whole = await list();
    await owner.query(`UPDATE asset.tokens SET name = '' WHERE token_id =
      (SELECT token0_id FROM market.positions JOIN market.pools USING (pool_id) WHERE position_id = 2)`);
    const { positions, pending } = await list();
    expect(pending).toBeGreaterThan(0);
    expect(positions.length + pending).toBe(whole.positions.length);
    expect(await read(summary, 200)).toMatchObject({ pending, ...withheld });
  });

  it('answers the count alone when no position is valued, never an empty account', async () => {
    const whole = await list();
    const direct = whole.positions.filter(({ id }) => !id.startsWith('solana:')).length;
    await owner.query(`${VALUATION} < 7`);
    expect((await expectPending(direct, whole)).pending).toBeGreaterThan(1);
  });

  it('gives every page the same count, and loses or repeats no valued position', async () => {
    await owner.query(`${VALUATION} = 2`);
    const whole = await list();
    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const page = (await read(`/v1/me/positions?limit=2${cursor ? `&cursor=${cursor}` : ''}`, 200)) as List;
      expect(page.pending).toBe(1);
      seen.push(...page.positions.map(({ id }) => id));
      cursor = page.nextCursor;
    } while (cursor);
    expect(seen).toEqual(whole.positions.map(({ id }) => id));
  });

  it('counts one that is missing data and contradictory once, beside another that is contradictory', async () => {
    const whole = await list();
    await owner.query(`${VALUATION} = 2`);
    await owner.query("UPDATE market.positions SET owner = decode(repeat('a1',20),'hex') WHERE position_id = 2");
    await expectPending(1, whole);
    await owner.query("UPDATE market.positions SET status = 'closed', closed_at = now() WHERE position_id = 1");
    await expectPending(2, whole);
    await owner.query("UPDATE market.positions SET status = 'open', closed_at = NULL WHERE position_id = 1");
  });
});

describe('a position whose stored rows contradict each other', () => {
  /** The same token as position 2, open in another pool: `own` in the account, or in another one. */
  const twin = (pool: string, own: boolean) =>
    owner.query(`INSERT INTO market.positions
      (chain_no,variant_id,position_model,pool_id,position_ref,owner,status,range_lower,range_upper,liquidity,block_number)
      SELECT chain_no,variant_id,position_model,${pool},decode(lpad(encode(position_ref,'hex'),64,'0'),'hex'),
        ${own ? 'owner' : "decode(repeat('bb',20),'hex')"},'open',-60,60,1,2
      FROM market.positions WHERE position_id = 2`);
  const twins = 'octet_length(position_ref) = 32 AND position_id > 60';
  afterEach(async () => {
    await owner.query(`
      DELETE FROM portfolio.valuations va USING portfolio.holdings h JOIN market.positions USING (position_id)
        WHERE va.holding_id = h.id AND ${twins};
      DELETE FROM portfolio.holdings h USING market.positions p WHERE p.position_id = h.position_id AND
        octet_length(p.position_ref) = 32 AND p.position_id > 60;
      DELETE FROM market.positions WHERE ${twins};
      DELETE FROM market.pools WHERE pool_ref = decode(repeat('eb',20),'hex');
      DELETE FROM dex.contracts WHERE role = 'position_manager';
      DELETE FROM dex.deployments WHERE slug = 'elsewhere';
      UPDATE market.positions SET liquidity = 1002 WHERE position_id = 2`);
  });

  it.each([
    ['closed', "status = 'closed', closed_at = now()"],
    [
      'burned before its history is read',
      "status = 'closed', closed_at = now(), liquidity = 0, revision = revision + 1",
    ],
    ['transferred before its history is read', "owner = decode(repeat('77',20),'hex'), revision = revision + 1"],
    ['without liquidity but still valued with principal', 'liquidity = 0, revision = revision + 1'],
    ['of an old range with new liquidity', 'range_upper = -400000, liquidity = 777, block_number = block_number + 1'],
  ])('is left out and counted when it is %s, and every other one is kept', async (_, change) => {
    const [whole, totals] = [await list(), await read(summary, 200)];
    const others = await read(all, 200, 'other');
    await owner.query(`UPDATE market.positions SET ${change} WHERE position_id = 2`);
    await expectPending(1, whole);
    // Whatever the page, and only for the account and the chain that hold it.
    expect(await read(first, 200)).toMatchObject({ pending: 1 });
    expect(await read(`${summary}?chain=base`, 200)).toMatchObject({ pending: 1, ...withheld });
    expect(await read(`${summary}?chain=solana`, 200)).toMatchObject({ pending: 0, activeRanges: expect.any(Number) });
    expect(await read(all, 200, 'empty')).toMatchObject({ positions: [], pending: 0 });
    expect(await read(all, 200, 'other')).toEqual(others);
    await read('/v1/me/wallets', 200);
    await read('/v1/me/portfolio/history?cursor=0', 200);
    await restore();
    await owner.query('UPDATE market.positions SET liquidity = 1002 WHERE position_id = 2');
    expect(await list()).toEqual(whole);
    expect(await read(summary, 200)).toEqual(totals);
  });

  it('keeps an open holding with zero liquidity and zero principal', async () => {
    const whole = await list();
    const update = `UPDATE portfolio.valuations SET amount0 = $1, amount1 = $2, value_usd = $3
      WHERE holding_id IN (SELECT id FROM portfolio.holdings WHERE position_id = 2)`;
    const { rows } = await owner.query(`SELECT amount0, amount1, value_usd FROM portfolio.valuations
      WHERE holding_id IN (SELECT id FROM portfolio.holdings WHERE position_id = 2)`);
    try {
      await owner.query('UPDATE market.positions SET liquidity = 0 WHERE position_id = 2');
      for (const amounts of [
        [0, 1],
        [1, 0],
      ]) {
        await owner.query(update, [...amounts, 1]);
        await expectPending(1, whole);
      }
      await owner.query(update, [0, 0, 0]);
      const page = await list();
      expect(page.pending).toBe(0);
      expect(page.positions.map(({ id }) => id)).toEqual(whole.positions.map(({ id }) => id));
    } finally {
      await owner.query(update, [rows[0].amount0, rows[0].amount1, rows[0].value_usd]);
    }
  });

  it('is counted once while its token is open in two pools, whoever owns the other row', async () => {
    const whole = await list();
    await twin('1', false);
    await expectPending(1, whole);
    await owner.query(`DELETE FROM market.positions WHERE ${twins}`);
    await twin('1', true);
    await expectPending(1, whole);
    // The other row is valued as well, and would be a good one alone: neither is shown.
    await owner.query(`
      INSERT INTO portfolio.holdings (principal_id, wallet_id, position_id, status, opened_at, capital_usd)
        SELECT h.principal_id, h.wallet_id, p.position_id, 'open', now(), 1
        FROM portfolio.holdings h, market.positions p WHERE h.position_id = 2 AND ${twins.replaceAll('position_', 'p.position_')};
      INSERT INTO portfolio.valuations
        (holding_id, principal_id, amount0, amount1, pool_tick, in_range, value_usd, value_state, block_number, as_of)
        SELECT h.id, h.principal_id, 1, 1, 0, true, 1, 'exact', 2, now()
        FROM portfolio.holdings h JOIN market.positions p USING (position_id)
        WHERE ${twins.replaceAll('position_', 'p.position_')}`);
    await expectPending(1, whole);
    await owner.query(`UPDATE market.positions SET status = 'closed', closed_at = now(), liquidity = 0 WHERE ${twins}`);
    await expectPending(1, whole);
    await owner.query(`UPDATE portfolio.holdings SET status = 'closed', closed_at = now()
      WHERE position_id IN (SELECT position_id FROM market.positions WHERE ${twins})`);
    expect(await list()).toEqual(whole);
  });

  it('is unavailable only when two rows may be one position or two', async () => {
    const whole = await list();
    await owner.query(`
      INSERT INTO dex.deployments (chain_no, vm, variant_id, slug, official_source)
        SELECT d.chain_no, d.vm, d.variant_id, 'elsewhere', 'test' FROM dex.deployments d
        JOIN market.pools USING (deployment_id) JOIN market.positions USING (pool_id) WHERE position_id = 2;
      INSERT INTO market.pools (chain_no, variant_id, family, pool_model, deployment_id, pool_ref, pair_id, token0_id,
          token1_id, fee_kind, fee_ppb, tick_spacing)
        SELECT p.chain_no, p.variant_id, p.family, p.pool_model, d.deployment_id, decode(repeat('eb',20),'hex'),
          p.pair_id, p.token0_id, p.token1_id, p.fee_kind, p.fee_ppb, p.tick_spacing
        FROM market.positions JOIN market.pools p USING (pool_id), dex.deployments d
        WHERE position_id = 2 AND d.slug = 'elsewhere'`);
    const elsewhere = "(SELECT pool_id FROM market.pools WHERE pool_ref = decode(repeat('eb',20),'hex'))";
    const contract = (deployment: string, byte: string) =>
      owner.query(`INSERT INTO dex.contracts (deployment_id, vm, role, address)
        VALUES (${deployment}, 'evm', 'position_manager', decode(repeat('${byte}',20),'hex'))
        ON CONFLICT (deployment_id, role) DO UPDATE SET address = excluded.address`);
    const [here, there] = [
      '(SELECT deployment_id FROM market.pools JOIN market.positions USING (pool_id) WHERE position_id = 2)',
      "(SELECT deployment_id FROM dex.deployments WHERE slug = 'elsewhere')",
    ];

    // Which contract each number is a token of is not stored: one position, or two.
    await twin(elsewhere, true);
    await read(first, 503);
    await read(summary, 503);
    await read(`${summary}?chain=base`, 503);
    await read(`${summary}?chain=solana`, 200);
    await read(all, 200, 'empty');
    // Two contracts: two tokens, and only the one with no history is not confirmed.
    await contract(here, 'c1');
    await contract(there, 'c2');
    await expectPending(1, whole, 0);
    // One contract: one token, in two pools.
    await contract(there, 'c1');
    await expectPending(1, whole);
  });

  it('is never an empty account when every position is one', async () => {
    const whole = await list();
    const direct = whole.positions.filter(({ id }) => !id.startsWith('solana:')).length;
    const { rows } = await owner.query('SELECT position_id, owner FROM market.positions WHERE position_id < 7');
    await owner.query("UPDATE market.positions SET owner = decode(repeat('77',20),'hex') WHERE position_id < 7");
    expect((await expectPending(direct, whole)).pending).toBeGreaterThan(1);
    for (const row of rows)
      await owner.query('UPDATE market.positions SET owner = $2 WHERE position_id = $1', [row.position_id, row.owner]);
    expect(await list()).toEqual(whole);
  });
});

it('leaves a withdrawn position whose token was kept out of the list and the count', async () => {
  const add = (liquidity: number) =>
    owner.query(
      `INSERT INTO market.positions
      (chain_no,variant_id,position_model,pool_id,position_ref,owner,status,range_lower,range_upper,liquidity,block_number)
      SELECT chain_no,variant_id,position_model,pool_id,decode('7e01','hex'),owner,'open',-60,60,$1,2
      FROM market.positions WHERE position_id = 2
      ON CONFLICT (pool_id,position_ref) DO UPDATE SET liquidity = excluded.liquidity`,
      [liquidity],
    );
  const [page, totals] = [await read(all, 200), await read(summary, 200)];
  expect(page).toMatchObject({ pending: 0 });
  await add(0);
  expect(await read(all, 200)).toEqual(page);
  expect(await read(summary, 200)).toEqual(totals);
  await add(1);
  expect(await read(all, 200)).toEqual({ ...(page as List), pending: 1 });
});

describe('a removed wallet', () => {
  const write = (server: string, ask: Ask, path: string) => {
    const headers = { ...cookie('full'), origin: webOrigin, 'idempotency-key': `wallet-${Math.random()}` };
    const body = ask.body === undefined ? {} : { 'content-type': 'application/json' };
    const sent = { ...ask, headers: { ...headers, ...body } };
    return server === 'Rust' ? askRust(rust.port, path, sent) : askTypeScript(app, path, sent);
  };
  const remove = (server: string) => write(server, { method: 'DELETE' }, `/v1/me/wallets/evm:${ADDRESS}`);
  const add = (server: string, privyWalletId: string) =>
    write(
      server,
      {
        method: 'POST',
        body: JSON.stringify({ family: 'evm', name: 'Second', privyWalletId, origin: 'created' }),
      },
      '/v1/me/wallets',
    );
  const names = ({ positions }: List) => positions.map(({ id }) => id);

  it.each([
    ['Rust', 'TypeScript', 'pw-second'],
    ['TypeScript', 'Rust', 'pw-second'],
    ['Rust', 'TypeScript', 'pw-second-again'],
  ])('takes its positions out, by %s, and brings them back, by %s under %s', async (from, to, key) => {
    const [whole, totals] = [await list(), await read(summary, 200)];
    const { rows } = await owner.query<{ held: string; kept: string }>(
      `SELECT count(*) FILTER (WHERE address = decode($1, 'hex')) AS held,
         count(*) FILTER (WHERE address <> decode($1, 'hex')) AS kept
       FROM portfolio.holdings h JOIN wallet.wallets w ON w.id = h.wallet_id
       WHERE h.status = 'open' AND h.principal_id = $2`,
      [ADDRESS.slice(2), FULL],
    );
    const [held, kept] = [Number(rows[0]?.held), Number(rows[0]?.kept)];
    expect(held).toBeGreaterThan(0);
    expect(kept).toBeGreaterThan(0);
    const others = await read(all, 200, 'other');

    expect((await remove(from)).status).toBe(204);
    const left = await list();
    expect(left.pending).toBe(0);
    expect(left.positions).toHaveLength(kept);
    expect(whole.positions).toEqual(expect.arrayContaining(left.positions));
    const shown = (await read(summary, 200)) as Summary;
    expect(shown.pending).toBe(0);
    expect(Object.values(shown.health).reduce((n, { positions }) => n + (positions ?? 0), 0)).toBe(kept);
    await read(`${summary}?chain=base`, 200);
    expect(await read(all, 200, 'other')).toEqual(others);

    // The address in another account: that one counts what the address owns, and gets no row of the first account's.
    await owner.query(
      `INSERT INTO wallet.wallets (principal_id, vm, address, kind, origin) VALUES ($1, 'evm', decode($2, 'hex'), 'linked', 'linked')`,
      [EMPTY, ADDRESS.slice(2)],
    );
    expect(await read(all, 200, 'empty')).toMatchObject({ positions: [], pending: held });
    expect(await read(summary, 200, 'empty')).toMatchObject({ pending: held, ...withheld });
    expect(names(await list())).toEqual(names(left));
    await owner.query('DELETE FROM wallet.wallets WHERE principal_id = $1', [EMPTY]);

    expect((await add(to, key)).status).toBe(201);
    const back = await list();
    expect(back.pending).toBe(0);
    expect(names(back)).toEqual(names(whole));
    expect(await read(summary, 200)).toEqual(totals);
  });
});
