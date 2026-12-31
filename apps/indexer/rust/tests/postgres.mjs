// Run the entire script through the shared build gate. Only the two new
// Testcontainer databases are passed to writers. No local stack is consulted.
import { execFileSync, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { isDeepStrictEqual } from 'node:util';
import { evmChains } from '@invictus/chains';
import { livePort } from '@invictus/data';
import { startCheckpoint, upsertPoolStates } from '@invictus/db';
import { createTestDatabase as migrated, startPostgres } from '@invictus/db/tests';
import { fromBase58, raydium, uniswap } from '@invictus/protocols';
import { raydiumClmmPool } from '@invictus/protocols/tests';
import { RedisContainer } from '@testcontainers/redis';
import { Redis } from 'ioredis';
import { sql } from 'kysely';
import pg from 'pg';
import config from '../../config.ts';
import { createDepthRefresh } from '../../src/chains/solana/depth.ts';
import { solanaRegistrySeed } from '../../src/chains/solana/program-seed.ts';
import { loadSolanaDeployments, registerSolanaPools } from '../../src/chains/solana/register.ts';
import { poolState } from '../../src/chains/solana/state.ts';
import { writeSolanaSwaps } from '../../src/chains/solana/store.ts';
import { emptyDraft } from '../../src/engine/define.ts';
import { createBatchContext } from '../../src/engine/indexing/context.ts';
import { createDecoder } from '../../src/engine/indexing/decode.ts';
import { dispatch } from '../../src/engine/indexing/dispatch.ts';
import { reconcileLive } from '../../src/engine/publish/reconcile.ts';
import { publishSwapsAndCandles } from '../../src/engine/publish/swaps.ts';
import { publishWarm } from '../../src/engine/publish/warm.ts';
import { buildRegistry } from '../../src/engine/registry.ts';
import { takeCheckpoint } from '../../src/engine/runtime/lease.ts';
import { loadDirectory } from '../../src/engine/store/directory.ts';
import { flush } from '../../src/engine/store/flush.ts';
import { loadDeployments, registerCreated } from '../../src/engine/store/register.ts';
import { rollback } from '../../src/engine/store/rollback.ts';
import { seedRegistry } from '../../src/engine/store/seed.ts';
import { v3Variant } from '../../src/protocols/uniswap/v3.ts';
import { v4Variant } from '../../src/protocols/uniswap/v4.ts';
import { CHAIN_NO, createTestDatabase } from '../../tests/integration/database.ts';
import { liquidityAt, outputOf, POOLS, swapAt } from '../../tests/integration/fixtures.ts';
import { groups } from './fixtures/events.mjs';

const archive = JSON.parse(
  readFileSync(new URL('../../../../packages/db/tests/fixtures/robinhood-swaps.json', import.meta.url), 'utf8'),
);
const keyOf = ({ variant, log }) => (variant === 'v3' ? log.address : `${log.address}:${log.topics[1]}`);
const pools = [...new Set(archive.map(keyOf))];
// The integration database supplies test scales and a pair. The observations
// supply every log, timestamp, pool reference and event identity.
async function seed(owner) {
  for (const pool of pools.slice(1)) {
    const ref = Buffer.from(pool.split(':')[1].slice(2), 'hex');
    await sql`INSERT INTO market.pools(chain_no,variant_id,family,pool_model,deployment_id,pool_ref,pair_id,
      token0_id,token1_id,fee_kind,tick_spacing)
      VALUES (${CHAIN_NO},2,'tick','singleton',2,${ref},1,1,2,'dynamic',60)`.execute(owner);
  }
}
function recorded() {
  const drafts = new Map(pools.map((pool) => [pool, emptyDraft()]));
  const batch = createBatchContext('eip155:4663', drafts);
  for (const row of archive) {
    const { variant, log } = row;
    const source = variant === 'v3' ? 'Pool' : 'PoolManager';
    const spec = variant === 'v3' ? v3Variant : v4Variant;
    const decode = createDecoder(`uniswap/${variant}`, new Map(Object.entries(spec.sources)));
    const event = decode(log, source, log.blockTimestamp * 1000);
    if (!event.args) throw Error('Undecodable recorded log');
    dispatch([event], () => ({ pool: keyOf(row), handler: spec.handlers[event.key] }), batch);
  }
  const output = batch.output();
  if (output.swaps.length !== archive.length) throw Error('Dropped recorded log');
  return output;
}
const container = await startPostgres();
const HANDOVER_PASSWORD = randomUUID();
async function withCache(run) {
  const image = /^\s+image:\s*(redis:\S+)\s*$/m.exec(
    readFileSync(new URL('../../../../infra/compose/compose-base.yaml', import.meta.url), 'utf8'),
  )?.[1];
  if (!image) throw Error('Missing Redis image');
  const server = await new RedisContainer(image).start();
  try {
    const redis = new Redis(server.getConnectionUrl(), { maxRetriesPerRequest: 1 });
    try {
      await run(redis, server.getMappedPort(6379));
      const keys = (await redis.keys('local:*')).sort();
      const values = {};
      for (const key of keys) {
        if (key.startsWith('local:swaps:')) {
          values[key] = (await redis.xrange(key, '-', '+')).map(([id, [field, row]]) => [id, field, JSON.parse(row)]);
        } else {
          const value = await redis.hgetall(key);
          if (value.json) value.json = JSON.parse(value.json);
          values[key] = value;
        }
      }
      if (!values['local:pool:1'] || values['local:swaps:1']?.length !== 2 || !values['local:candle:1:1m'])
        throw Error('Missing reconciled values');
      return values;
    } finally {
      redis.disconnect();
    }
  } finally {
    await server.stop();
  }
}
async function reference(db, redis) {
  const key = { chainNo: CHAIN_NO, dataset: 'swaps', scope: '' };
  await startCheckpoint(db, key);
  await takeCheckpoint(db, key);
  const start = await takeCheckpoint(db, key);
  const first = swapAt(POOLS[0], 1800000030, 1, 1n << 96n, 10n);
  const second = swapAt(POOLS[0], 1800000050, 2, 2n << 96n, 20n);
  const older = swapAt(POOLS[0], 1799999800, 3, 3n << 96n, 30n);
  const changes = [
    liquidityAt(POOLS[0], first.event.block, 0, -60, 60, 20n),
    liquidityAt(POOLS[0], second.event.block, 1, -60, 60, -10n),
  ];
  const deployments = await loadDeployments(db, CHAIN_NO);
  const [emitter] = [...deployments].find(([, d]) => d.variant === 'v3');
  const token = (byte) => ({ kind: 'address', value: '0x' + byte.repeat(20) });
  const registration = {
    pool: POOLS[1],
    event: { ...older.event, emitter },
    info: { token0: token('33'), token1: token('44'), tickSpacing: 60, feePpb: 3000000n },
  };
  for (const expected of [1, 0]) {
    const result = await registerCreated(db, 'eip155:4663', CHAIN_NO, deployments, [registration]);
    if (result.registered !== expected) throw Error('Unexpected registration result');
  }
  const point = ({ event }) => ({ block: BigInt(event.block), hash: Buffer.from(event.blockHash.slice(2), 'hex') });
  const directory = new Map([[POOLS[0], { poolId: '1', decimals0: 18, decimals1: 6 }]]);
  const base = { db, chainNo: CHAIN_NO, directory };
  const recordedDirectory = new Map(
    pools.map((key, i) => [key, { poolId: String(i + 2), decimals0: 18, decimals1: 6 }]),
  );
  const output = recorded();
  await flush({
    ...base,
    directory: recordedDirectory,
    expect: start.revision,
    tip: point(output.swaps.at(-1)),
    forkBound: 64,
    output,
  });
  const port = livePort(redis);
  const bounds = { length: 100, ttlSeconds: 600 };
  const batch = outputOf([older, first, second], changes);
  for (const expect of [start.revision + 1n, start.revision + 2n]) {
    const flushed = await flush({
      ...base,
      expect,
      tip: point(second),
      forkBound: 64,
      output: batch,
    });
    await publishWarm(port, 'local', directory, batch.touched, 2);
    await publishSwapsAndCandles(port, 'local', directory, batch, flushed.candles, bounds, 2);
  }
  await rollback({ ...base, expect: start.revision + 3n, to: point(first) });
  await reconcileLive({ ...base, port, env: 'local', tip: point(first).block, window: 64, bounds, concurrency: 2 });
}
async function compare(a, b) {
  let differences = 0;
  const wallClock = new Set([
    'network.checkpoints.updated_at',
    'market.pools.created_at',
    'market.pairs.decided_at',
    'asset.tokens.created_at',
    'system.outbox.created_at',
  ]);
  for (const table of [
    'network.checkpoints',
    'network.reorgs',
    'dex.hooks',
    'market.pools',
    'market.pairs',
    'asset.tokens',
    'market.swaps',
    'market.pool_state',
    'market.pool_reserves',
    'market.pool_days',
    'market.candles_ltf',
    'market.candles_htf',
    'market.candle_coverage',
    'market.pool_depth_changes',
    'market.pool_depth',
    'market.pool_invalidations',
    'system.outbox',
  ]) {
    const rows = async (db) =>
      (
        await sql`SELECT to_jsonb(r)::text AS row FROM ${sql.table(table)} r
          ORDER BY (to_jsonb(r)-'updated_at'-'created_at'-'decided_at'-'status')::text`.execute(db)
      ).rows.map((r) => JSON.parse(r.row, (_k, v, ctx) => (typeof v === 'number' ? { number: ctx.source } : v)));
    const [left, right] = await Promise.all([rows(a), rows(b)]);
    for (let i = 0; i < Math.max(left.length, right.length); i++) {
      for (const key of new Set([...Object.keys(left[i] ?? {}), ...Object.keys(right[i] ?? {})])) {
        if (!isDeepStrictEqual(left[i]?.[key], right[i]?.[key])) {
          // Column default now() is evaluated on independent database clocks.
          if (wallClock.has(`${table}.${key}`) && left[i]?.[key] && right[i]?.[key]) {
            console.log(table, i, key, 'database clock differs');
            continue;
          }
          // Rust trusts a pool created by a registered factory. TypeScript left it unverified, so no window ever ran.
          if (
            `${table}.${key}` === 'market.pools.status' &&
            left[i]?.[key] === 'discovered' &&
            right[i]?.[key] === 'verified'
          )
            continue;
          console.error(table, i, key, left[i]?.[key], right[i]?.[key]);
          differences++;
        }
      }
    }
    console.log(table, left.length, right.length);
  }
  if (differences) throw new Error(`${differences} field differences`);
}
function runRust(test, url, port, env = {}) {
  execFileSync(
    'cargo',
    [
      'test',
      '--locked',
      '-p',
      'invictus-indexer',
      '--features',
      'live-store',
      '--test',
      test === 'discovery' ? 'discovery' : 'postgres',
      '--',
      '--ignored',
      '--exact',
      test,
      // The rollup prints the time and buffers of one refresh page.
      ...(test === 'rollup' ? ['--nocapture'] : []),
    ],
    {
      stdio: 'inherit',
      env: {
        ...process.env,
        CARGO_BUILD_JOBS: '2',
        INDEXER_TEST_CONTAINER: url,
        INDEXER_REDIS_CONTAINER_PORT: String(port),
        ...env,
      },
    },
  );
}
const solana = 8;
async function program(owner) {
  const address = Buffer.from(fromBase58(raydiumClmmPool.owner));
  await owner.transaction().execute(async (trx) => {
    await sql`INSERT INTO network.chains(chain_no,caip2,slug,vm,name,confirmations,reorg_window,sign_window_ms)
        VALUES (${solana},'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp','solana','svm','Solana',1,1,1000)`.execute(trx);
    await sql`INSERT INTO dex.protocols(slug,name) VALUES ('raydium','Raydium')`.execute(trx);
    await sql`INSERT INTO dex.variants(protocol_id,slug,vm,family,pool_model,position_model,fee_kind,fees_accrue,has_hooks)
        VALUES (2,'clmm','svm','tick','account','nft','fixed','claimable',false)`.execute(trx);
    await sql`INSERT INTO dex.deployments(chain_no,vm,variant_id,slug,official_source)
        VALUES (${solana},'svm',3,'raydium-clmm','test')`.execute(trx);
    await sql`INSERT INTO dex.contracts(deployment_id,role,vm,address) VALUES (3,'program','svm',${address})`.execute(
      trx,
    );
  });
}
async function finalized() {
  const open = () => createTestDatabase(container.url, []);
  const ts = await open();
  try {
    const rust = await open();
    try {
      if (ts.url === rust.url) throw Error('Expected isolated databases');
      const vectors = JSON.parse(readFileSync(new URL('./fixtures/swaps.json', import.meta.url), 'utf8'));
      const { pool, normal } = vectors.find((v) => v.pool.variant === 'clmm');
      const record = normal.swaps[0];
      const swap = { ...record, blockHash: Buffer.alloc(32, 9), timeMs: 1700000001000 };
      for (const key of ['sqrtPrice', 'amount0', 'amount1', 'liquidity', 'feePpb', 'reserve0', 'reserve1']) {
        if (swap[key] !== null) swap[key] = BigInt(swap[key]);
      }
      const db = ts.indexer;
      for (const { owner } of [ts, rust]) await program(owner);
      runRust('process_standby', rust.url);
      const decoded = raydium.decodeClmmPool(raydiumClmmPool, raydiumClmmPool.owner);
      if (!decoded.ok) throw Error('Invalid CLMM fixture');
      const { tokenMint0, tokenMint1 } = decoded.pool;
      const mint = { owner: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA', lamports: 1n, data: new Uint8Array(82) };
      const registration = {
        address: pool.address,
        pool: raydiumClmmPool,
        mints: new Map([
          [tokenMint0, mint],
          [tokenMint1, mint],
        ]),
        slot: 1,
        observedAt: new Date(0),
      };
      const deployments = await loadSolanaDeployments(db, solana);
      for (const expected of [1, 0]) {
        const result = await registerSolanaPools(db, solana, deployments, [registration]);
        if (result.registered !== expected || result.refused.length) throw Error('CLMM registration failed');
      }
      runRust('registered', rust.url);
      for (const { owner } of [ts, rust]) {
        await sql`UPDATE asset.tokens SET decimals=CASE WHEN address=${Buffer.from(fromBase58(tokenMint0))} THEN 9 ELSE 6 END WHERE chain_no=${solana}`.execute(
          owner,
        );
      }
      await startCheckpoint(db, { chainNo: solana, dataset: 'swaps', scope: pool.address });
      const directory = new Map([[pool.address, { poolId: '1', decimals0: 9, decimals1: 6 }]]);
      for (const expect of [0n, 1n]) {
        await writeSolanaSwaps({
          db,
          chainNo: solana,
          pool: pool.address,
          expect,
          advance: { signature: swap.signature, slot: swap.slot },
          directory,
          swaps: [swap],
        });
      }
      const slot = 466547986;
      const now = () => 1794096000000;
      const state = poolState({ poolId: 1n, slot, observedAt: new Date(now()), pool: raydiumClmmPool });
      if (!state.ok) throw Error('Cannot read CLMM state');
      await upsertPoolStates(db, [state.row]);
      const reasons = [];
      const refresh = createDepthRefresh({
        db,
        read: async () => [null],
        settings: () => ({ depthRefreshMs: 60000, depthMaxArrays: 1 }),
        now,
        report: (_pool, reason) => reasons.push(reason),
      });
      await refresh([{ variant: 'clmm', key: pool.address, poolId: '1', slot, account: raydiumClmmPool }]);
      if (!isDeepStrictEqual(reasons, ['extension-missing'])) throw Error('Unexpected CLMM depth');
      runRust('finalized', rust.url);
      await compare(ts.owner, rust.owner);
    } finally {
      await rust.close();
    }
  } finally {
    await ts.close();
  }
}
async function handlers() {
  const ts = await createTestDatabase(container.url, []);
  try {
    const rust = await createTestDatabase(container.url, []);
    try {
      if (ts.url === rust.url) throw Error('Expected isolated databases');
      const rows = groups();
      const numbers = new Map([['eip155:4663', CHAIN_NO]]);
      for (const { id } of evmChains) if (!numbers.has(id)) numbers.set(id, CHAIN_NO + numbers.size);
      for (const { owner } of [ts, rust]) {
        await owner.transaction().execute(async (trx) => {
          for (const { id, slug } of evmChains) {
            const no = numbers.get(id);
            if (no === CHAIN_NO) continue;
            await sql`INSERT INTO network.chains(chain_no,caip2,slug,vm,name,confirmations,reorg_window,sign_window_ms)
              VALUES(${no},${id},${slug.toLowerCase()},'evm',${slug},1,64,1000)`.execute(trx);
          }
          for (const { pair, chain, singleton, emitter, family } of rows) {
            const [protocol, variant] = pair.split('/');
            const no = numbers.get(chain);
            const role = singleton ? 'pool_manager' : 'factory';
            // createTestDatabase already installed these two deployments.
            // Use the selected chain's emitting address for each existing role.
            if (no === CHAIN_NO && (pair === 'uniswap/v3' || pair === 'uniswap/v4')) {
              await sql`UPDATE dex.contracts SET address=${Buffer.from(emitter.slice(2), 'hex')}
                WHERE deployment_id=${singleton ? 2 : 1} AND role=${role}`.execute(trx);
              continue;
            }
            const fees = family === 'bin' ? 'in_bins' : family === 'reserve' ? 'in_reserves' : 'claimable';
            const position = family === 'bin' ? 'bin_shares' : family === 'tick' ? 'nft' : 'lp_token';
            await sql`INSERT INTO dex.protocols(slug,name) VALUES(${protocol},${protocol}) ON CONFLICT DO NOTHING`.execute(
              trx,
            );
            await sql`INSERT INTO dex.variants(protocol_id,slug,vm,family,pool_model,position_model,fee_kind,fees_accrue,has_hooks)
              SELECT protocol_id,${variant},'evm',${family},${singleton ? 'singleton' : 'contract'},${position},'dynamic',${fees},${singleton}
              FROM dex.protocols WHERE slug=${protocol} ON CONFLICT DO NOTHING`.execute(trx);
            const {
              rows: [deployment],
            } = await sql`INSERT INTO dex.deployments(chain_no,vm,variant_id,slug,official_source)
              SELECT ${no},'evm',variant_id,${`fixture-${protocol}-${variant}`},'test' FROM dex.variants v JOIN dex.protocols p USING(protocol_id)
              WHERE p.slug=${protocol} AND v.slug=${variant} RETURNING deployment_id`.execute(trx);
            await sql`INSERT INTO dex.contracts(deployment_id,role,vm,address)
              VALUES(${deployment.deployment_id},${role},'evm',${Buffer.from(emitter.slice(2), 'hex')})`.execute(trx);
          }
        });
      }
      const db = ts.indexer;
      for (const { chain, output, pair } of rows) {
        const chainNo = numbers.get(chain);
        const key = { chainNo, dataset: 'swaps', scope: '' };
        await startCheckpoint(db, key);
        const checkpoint = await takeCheckpoint(db, key);
        const deployments = await loadDeployments(db, chainNo);
        const result = await registerCreated(db, chain, chainNo, deployments, output.registered);
        if (result.registered !== 1) throw Error(`registration failed for ${pair}: ${result.refused[0]?.reason}`);
        const { event } = output.registered[0];
        const tip = { block: BigInt(event.block), hash: Buffer.from(event.blockHash.slice(2), 'hex') };
        await flush({
          db,
          chainNo,
          expect: checkpoint.revision,
          tip,
          output,
          directory: await loadDirectory(db, chainNo),
          forkBound: 64,
        });
      }
      runRust('handlers', rust.url);
      await compare(ts.owner, rust.owner);
      console.log('Non-swap handler deployments matched', rows.length);
    } finally {
      await rust.close();
    }
  } finally {
    await ts.close();
  }
}
function runLib(test, url) {
  execFileSync(
    'cargo',
    [
      'test',
      '--locked',
      '-p',
      'invictus-indexer',
      '--features',
      'live-store',
      '--lib',
      test,
      '--',
      '--exact',
      '--ignored',
      '--nocapture',
    ],
    { stdio: 'inherit', env: { ...process.env, INDEXER_TEST_CONTAINER: url } },
  );
}
function seedRust(url) {
  execFileSync(
    'cargo',
    [
      'run',
      '--locked',
      '-p',
      'invictus-indexer',
      '--features',
      'live-store',
      '--bin',
      'invictus-indexer',
      '--',
      'seed',
    ],
    {
      stdio: 'inherit',
      env: { ...process.env, INVICTUS_ENV: 'local', DATABASE_URL: url },
    },
  );
}
async function discovery() {
  const ts = await migrated(container.url);
  try {
    const rust = await migrated(container.url);
    try {
      await seedRegistry(ts.owner, buildRegistry(config), solanaRegistrySeed);
      const snapshot = async (db) => {
        const rows = [];
        for (const table of ['network.chains', 'dex.protocols', 'dex.variants', 'dex.deployments', 'dex.contracts']) {
          const result =
            await sql`SELECT to_jsonb(t) - 'created_at' AS row FROM ${sql.table(table)} t ORDER BY 1`.execute(db);
          rows.push(result.rows);
        }
        return rows;
      };
      const expected = await snapshot(ts.owner);
      // The Rust seed starts new configured chains visible. Subsequent runs preserve console decisions.
      const configured = await sql`SELECT DISTINCT chain_no FROM dex.deployments WHERE status<>'retired'`.execute(
        ts.owner,
      );
      const chains = new Set(configured.rows.map((row) => row.chain_no));
      for (const { row } of expected[0]) row.enabled = chains.has(row.chain_no);
      // TypeScript uses a one-slot reorg window. Rust retains the configured confirmed tip.
      expected[0].find(({ row }) => row.vm === 'svm').row.reorg_window = 64;
      for (let i = 0; i < 2; i++) {
        seedRust(rust.url);
        const actual = await snapshot(rust.owner);
        // Rust additionally follows PumpSwap. Check its whole foreign-key chain
        // separately so every original EVM and Solana row is still compared.
        const pump = actual[1].find(({ row }) => row.slug === 'pump')?.row;
        const variant = actual[2].find(({ row }) => row.protocol_id === pump?.protocol_id)?.row;
        const deployment = actual[3].find(({ row }) => row.variant_id === variant?.variant_id)?.row;
        const contract = actual[4].find(({ row }) => row.deployment_id === deployment?.deployment_id)?.row;
        if (!pump || variant?.slug !== 'pumpswap' || deployment?.vm !== 'svm' || contract?.role !== 'program')
          throw Error('Missing PumpSwap deployment');
        for (const [i, extra] of [pump, variant, deployment, contract].entries())
          actual[i + 1] = actual[i + 1].filter(({ row }) => row !== extra);
        // Rust also registers the position managers, which TypeScript only lists.
        actual[4] = actual[4].filter(({ row }) => row.role !== 'position_manager');
        if (!isDeepStrictEqual(expected, actual)) {
          const i = actual.findIndex((rows, index) => !isDeepStrictEqual(rows, expected[index]));
          const j = actual[i].findIndex((row, index) => !isDeepStrictEqual(row, expected[i][index]));
          console.error(i, j, actual[i][j], expected[i][j]);
          throw Error('Registry differs from TypeScript');
        }
      }
      console.log(
        'Registry matched twice',
        expected.map((rows) => rows.length),
      );
      const managers = await sql`SELECT c.caip2||' 0x'||encode(m.address,'hex') AS manager FROM dex.contracts m
        JOIN dex.deployments d USING(deployment_id) JOIN network.chains c USING(chain_no)
        WHERE m.role='position_manager' AND d.slug='uniswap-v3' ORDER BY 1`.execute(rust.owner);
      const listed = uniswap.deployments
        .filter((d) => d.role === 'positionManager' && d.variant === 'v3')
        .map((d) => `${d.chain} ${d.address.toLowerCase()}`);
      if (
        !isDeepStrictEqual(
          managers.rows.map((r) => r.manager),
          listed.sort(),
        )
      )
        throw Error('Seeded position managers differ from the protocol list');
      const anchors = await sql`SELECT g.slug,t.decimals FROM asset.anchors a JOIN asset.tokens t USING(token_id)
        JOIN asset.groups g USING(group_id) JOIN network.chains c USING(chain_no)
        WHERE c.vm='svm' AND g.slug IN ('sol','usdc','usdt') ORDER BY g.slug`.execute(rust.owner);
      if (
        !isDeepStrictEqual(
          anchors.rows.map((r) => [r.slug, r.decimals]),
          [
            ['sol', 9],
            ['sol', 9],
            ['usdc', 6],
            ['usdt', 6],
          ],
        )
      )
        throw Error('Seed did not install the Solana registry');
      const natives = await sql`SELECT c.slug||' '||t.symbol||' '||t.decimals AS coin FROM asset.tokens t
        JOIN network.chains c USING(chain_no) WHERE t.standard='native' ORDER BY 1`.execute(rust.owner);
      const coins = natives.rows.map((r) => r.coin);
      if (
        !isDeepStrictEqual(coins, [
          'arc USDC 18',
          'base ETH 18',
          'bsc BNB 18',
          'ethereum ETH 18',
          'hyperevm HYPE 18',
          'robinhood ETH 18',
          'solana SOL 9',
        ])
      )
        throw Error(`Seeded gas coins differ: ${coins}`);
      const { rows: unlisted } = await sql`SELECT t.token_id FROM asset.anchors a JOIN asset.tokens t USING(token_id)
        WHERE t.trust_tier<>'trusted'`.execute(rust.owner);
      const { rows: wrapped } = await sql`SELECT w.symbol FROM asset.tokens w JOIN asset.tokens n
        ON n.token_id=w.equivalent_id AND n.standard='native' ORDER BY 1`.execute(rust.owner);
      if (unlisted.length > 0 || wrapped.map((r) => r.symbol).join() !== 'SOL,WBNB,WETH,WETH')
        throw Error('Seeded tokens are not trusted or not tied to their gas coin');
      runRust('discovery', rust.url);
      const {
        rows: [counts],
      } = await sql`SELECT
        (SELECT count(*) FROM asset.tokens t WHERE t.standard<>'native' AND NOT EXISTS (SELECT FROM asset.anchors a WHERE a.token_id=t.token_id)) AS tokens,
        (SELECT count(*) FROM system.outbox WHERE topic='token.discovered') AS discoveries,
        (SELECT count(DISTINCT key) FROM system.outbox WHERE topic='token.discovered') AS keys,
        (SELECT count(*) FROM system.outbox WHERE topic='swap') AS swaps`.execute(rust.owner);
      if (counts.tokens !== counts.discoveries || counts.tokens !== counts.keys || counts.swaps !== '3')
        throw Error('Discovery outbox differs');
      console.log('Discovery outbox matched', counts);
      await sql`UPDATE dex.deployments SET slug='removed' WHERE deployment_id IN
        (SELECT min(deployment_id) FROM dex.deployments GROUP BY vm)`.execute(rust.owner);
      seedRust(rust.url);
      const retired =
        await sql`SELECT vm FROM dex.deployments WHERE status='retired' AND slug='removed' ORDER BY vm`.execute(
          rust.owner,
        );
      if (
        !isDeepStrictEqual(
          retired.rows.map((r) => r.vm),
          ['evm', 'svm'],
        )
      )
        throw Error('Missing retired deployments');
    } finally {
      await rust.drop();
    }
  } finally {
    await ts.drop();
  }
}
async function positions() {
  const db = await migrated(container.url);
  try {
    seedRust(db.url);
    const user = '01900000-0000-7000-8000-00000000000a';
    await sql`INSERT INTO users.principals(id) VALUES (${user})`.execute(db.owner);
    await sql`INSERT INTO wallet.wallets(id,principal_id,vm,address,kind,origin)
      VALUES (${user},${user},'evm',${Buffer.alloc(20, 4)},'imported','imported')`.execute(db.owner);
    runLib('positions::tests::followed_wallets_from_an_empty_database', db.url);
  } finally {
    await db.drop();
  }
}
async function windows(test, pools = [1]) {
  const db = await createTestDatabase(
    container.url,
    pools.map((n) => Buffer.alloc(20, n)),
  );
  try {
    runRust(test, db.url);
  } finally {
    await db.close();
  }
}
const RUNBOOKS = new URL('../../../../infra/runbooks/', import.meta.url);
const COMMANDS = [...readFileSync(new URL('indexer-handover.md', RUNBOOKS), 'utf8').matchAll(/^ *(psql .*)$/gm)].map(
  ([, command]) => command,
);
/** Runs the runbook's own command for one of its scripts, logged in as the indexer with that role's limits. */
function runbook(url, name, { chain = CHAIN_NO, checked = '' } = {}) {
  const command = COMMANDS.find((line) => line.endsWith(name));
  if (command === undefined) throw new Error(`the runbook has no command for ${name}`);
  const database = new URL(url).pathname;
  const line = command.replace('<chain_no>', String(chain)).replace('<checked>', checked);
  const run = spawnSync(
    'docker',
    [
      ...['exec', '-w', '/', '-e', 'PSQLRC=/dev/null', '-e'],
      `DATABASE_URL=postgres://indexer:${HANDOVER_PASSWORD}@127.0.0.1:5432${database}`,
      ...[container.id, 'sh', '-ec', `${line} -At -c 'SHOW statement_timeout'`],
    ],
    { encoding: 'utf8' },
  );
  const lines = run.stdout
    .trim()
    .split('\n')
    .filter((row) => !/^(SET|DO)$/.test(row));
  return { status: run.status, limit: lines.pop(), lines, error: run.stderr.trim() };
}
/** The number of frames in each status, and the time of the check. */
function checkFrames(url) {
  const { status, limit, lines, error } = runbook(url, 'indexer-handover-check.sql');
  if (status !== 0 || limit !== '10min') throw new Error(`check: ${status} ${limit} ${error}`);
  const checked = lines.pop();
  return { checked, frames: Object.fromEntries(lines.map((row) => row.split('|')).map((c) => [c[0], Number(c[1])])) };
}
function expected(found, want, when) {
  if (!isDeepStrictEqual(found, want)) throw new Error(`${when}: ${JSON.stringify(found)}`);
}
/** One pool, priced for ten days on both sides of `t`, whose Rust runs write swaps at offsets from it. */
async function handoverPool(t, run) {
  const db = await createTestDatabase(container.url, [Buffer.alloc(20, 1)]);
  try {
    await sql`UPDATE asset.tokens SET decimals=CASE token_id WHEN 1 THEN 18 ELSE 6 END WHERE chain_no=${CHAIN_NO}`.execute(
      db.owner,
    );
    await sql`INSERT INTO asset.usd_observations(token_id,observed_at,valid_until,price_usd,source,after_pool)
      SELECT id,to_timestamp(${t - 864_000}),to_timestamp(${t + 864_000}),usd,'routes',NULL
      FROM (VALUES (1,2200),(2,0.999)) v(id,usd)`.execute(db.owner);
    const rust = (swaps = [], finds = '') =>
      runRust('handback', db.url, undefined, {
        HANDBACK_SWAPS: swaps.map(([offset, n]) => `${t + offset}:${n}`).join(),
        HANDBACK_FINDS: finds,
      });
    const typescript = async ({ undoFrom, at }) => {
      const base = {
        db: db.indexer,
        chainNo: CHAIN_NO,
        directory: new Map([[POOLS[0], { poolId: '1', decimals0: 18, decimals1: 6 }]]),
      };
      let { revision } = await takeCheckpoint(db.indexer, { chainNo: CHAIN_NO, dataset: 'swaps', scope: '' });
      if (undoFrom !== undefined) {
        const to = { block: BigInt((t + undoFrom) / 2 - 1), hash: Buffer.alloc(32, 8) };
        await rollback({ ...base, expect: revision, to });
        revision += 1n;
      }
      const swap = swapAt(POOLS[0], t + at, 60, 1n << 96n, 90000n);
      const tip = { block: BigInt(swap.event.block), hash: Buffer.from(swap.event.blockHash.slice(2), 'hex') };
      await flush({ ...base, expect: revision, tip, forkBound: 64, output: outputOf([swap]) });
    };
    const repair = () => {
      const { status, limit, error } = runbook(db.url, 'indexer-handover-repair.sql');
      if (status !== 0 || limit !== '30min' || !error.includes('1 pools owe a rebuild'))
        throw new Error(`repair: ${status} ${limit} ${error}`);
    };
    await run({ db, rust, typescript, repair, frames: () => checkFrames(db.url).frames });
  } finally {
    await db.close();
  }
}
/** Rust, then TypeScript, then Rust again on one database. Each case leaves the newest minute as Rust did not store it. */
async function handback(name, { undoFrom, at, next, expire = false }) {
  const t = 1_800_000_030;
  await handoverPool(t, async ({ db, rust, typescript, repair, frames }) => {
    rust([
      [-180_000, 1],
      [-120, 2],
      [0, 3],
    ]);
    expected(frames(), { match: 6 }, `${name}, after the first Rust run`);
    if (expire) await sql`SELECT drop_chunks('market.swaps', to_timestamp(${t - 86_400}))`.execute(db.owner);
    await typescript({ undoFrom, at });
    rust(next ? [[120, 9]] : []);
    expected(frames(), { differs: 6 }, `${name}, before the repair`);
    repair();
    expected(frames(), { pending: 6 }, `${name}, before the rebuild`);
    // The minute whose swaps expired is kept.
    rust([], expire ? '1:6' : '0:6');
    expected(frames(), { match: 6 }, `${name}, after the rebuild`);
    await sql`UPDATE market.pool_due SET window_at=now(),revalue='{(,)}'`.execute(db.owner);
    expected(frames(), { match: 6 }, `${name}, while a price waits`);
    console.log('Handover repaired', name);
  });
}
const headNow = (db) =>
  db.owner.transaction().execute(async (trx) => {
    await sql`UPDATE network.heads SET latest_time=now() WHERE chain_no=${CHAIN_NO}`.execute(trx);
    await sql`UPDATE market.pool_due SET window_at=now()`.execute(trx);
  });
/** The first swaps are a day old, so the day before them has no raw chunk. Nothing has expired. */
async function youngHandover() {
  const t = Math.floor(Date.now() / 2000) * 2 - 36_000;
  await handoverPool(t, async ({ db, rust, typescript, repair, frames }) => {
    rust([
      [-50_520, 1],
      [0, 3],
    ]);
    await typescript({ undoFrom: 0, at: 0 });
    await headNow(db);
    rust();
    expected(frames(), { differs: 1, match: 5 }, 'a young database, before the repair');
    for (const script of ['repair', 'check', 'cards']) {
      const wrong = runbook(db.url, `indexer-handover-${script}.sql`, { chain: 9, checked: 'now/1' });
      if (wrong.status !== 3 || !wrong.error.includes('chain 9 has no pools'))
        throw new Error(`${script} of a chain without pools: ${wrong.status} ${wrong.error}`);
    }
    expected(frames(), { differs: 1, match: 5 }, 'a young database, after a repair of the wrong chain');
    repair();
    expected(frames(), { match: 5, pending: 1 }, 'a young database, before the rebuild');
    // The oracle wants previous figures too, which the day frame rightly does not state.
    rust([], '0:5');
    expected(frames(), { match: 6 }, 'a young database, after the rebuild');
  });
}
/** The last trade is nearly as old as raw swaps get, and the one before it has been dropped by the retention rule. */
async function expiredHandover() {
  const t = Math.floor(Date.now() / 2000) * 2 - 29.5 * 86_400;
  await handoverPool(t, async ({ db, rust, repair, frames }) => {
    rust([
      [-47 * 3600, 1],
      [-120, 2],
      [0, 3],
    ]);
    await sql`DELETE FROM network.heads`.execute(db.owner);
    await sql`UPDATE market.pool_due SET window_at=now()`.execute(db.owner);
    rust();
    expected(frames(), { match: 6 }, 'an old trade, before its history expires');
    await sql`SELECT drop_chunks('market.swaps', now()-interval '30 days')`.execute(db.owner);
    // Each frame's price change opens at the expired trade.
    expected(frames(), { expired: 6 }, 'an old trade, after its history expired');
    // A late write to another chain brings an expired chunk back.
    await db.owner.transaction().execute(async (trx) => {
      // The other chain and its pool do not exist here, so skip the foreign keys.
      await sql`SET LOCAL session_replication_role=replica`.execute(trx);
      await sql`INSERT INTO market.swaps SELECT (jsonb_populate_record(s,jsonb_build_object('chain_no',9,'pool_id',999,
        'block_time',now()-interval '40 days'))).* FROM market.swaps s LIMIT 1`.execute(trx);
    });
    expected(frames(), { expired: 6 }, 'an old trade, after a late write to another chain');
    repair();
    rust([], '1:0');
    expected(frames(), { expired: 6 }, 'an old trade, after the rebuild');
  });
}
/** Cards due before the check hold the last step, later ones only while they still show an older figure. */
async function handoverCards() {
  await handoverPool(1_800_000_030, async ({ db, rust }) => {
    // The first swap lets the hour and the day state a volume.
    rust([
      [-180_000, 1],
      [0, 3],
    ]);
    const waiting = (checked) => {
      const { status, lines, error } = runbook(db.url, 'indexer-handover-cards.sql', { checked });
      if (status !== 0) throw new Error(`cards: ${status} ${error}`);
      return Number(lines[0]);
    };
    // Its sources can be dated ahead of the database's clock.
    const card = (volume) =>
      sql`INSERT INTO market.pool_cards AS c(pool_id,chain_no,protocol_id,variant_id,base_token_id,quote_token_id,has_hook,
          liquidity,volume_1h_usd,tvl_usd,fee_apr_1d,as_of)
        SELECT 1,${CHAIN_NO},1,1,1,2,false,'active',${sql.raw(volume)},h.tvl_usd,d.fee_apr,now()+interval '1 hour'
        FROM market.pool_windows h JOIN market.pool_windows d USING(pool_id)
        WHERE h.pool_id=1 AND h.timeframe='1h' AND d.timeframe='1d'
        ON CONFLICT(pool_id) DO UPDATE SET volume_1h_usd=excluded.volume_1h_usd`.execute(db.owner);
    const due = (at) => sql`UPDATE market.pool_due SET card_at=${sql.raw(at)}`.execute(db.owner);
    await card('h.volume_usd');
    await due("now()-interval '1 hour'");
    let { checked } = checkFrames(db.url);
    expected(waiting(checked), 1, 'a card due before the check');
    await due('now()');
    expected(waiting(checked), 0, 'a card with the checked figure, due again after the check');
    await card('h.volume_usd+1');
    expected(waiting(checked), 0, 'a card written after the check, due again');
    checked = checkFrames(db.url).checked;
    await due('now()');
    expected(waiting(checked), 1, 'a card with an older figure, made due again after the check');
    await due('NULL');
    expected(waiting(checked), 0, 'a card that is not due');
  });
}
/** Every command of infra/runbooks/indexer-handover.md. */
async function handover() {
  const admin = new pg.Client({ connectionString: container.url });
  await admin.connect();
  await admin.query(`ALTER ROLE indexer LOGIN PASSWORD '${HANDOVER_PASSWORD}'`);
  await admin.end();
  execFileSync('docker', ['exec', container.id, 'mkdir', '-p', '/infra']);
  execFileSync('docker', ['cp', fileURLToPath(RUNBOOKS), `${container.id}:/infra/runbooks`]);
  await handback('a second swap at the last counted instant', { at: 0, next: false });
  await handback('a last block replaced by another of the same instant', { undoFrom: 0, at: 0, next: true });
  await handback('a last block replaced by one in the next minute', { undoFrom: 0, at: 60, next: true });
  await handback('every kept swap replaced by a later one', { undoFrom: -120, at: 60, next: true, expire: true });
  await youngHandover();
  await expiredHandover();
  await handoverCards();
}
async function rollup() {
  // One pool for the random history and one for the busy history.
  const db = await createTestDatabase(
    container.url,
    [1, 2].map((n) => Buffer.alloc(20, n)),
  );
  try {
    runRust('rollup', db.url);
  } finally {
    await db.close();
  }
}
try {
  await rollup();
  for (const test of ['quiet', 'rebuild', 'fork', 'shorter', 'compressed', 'handover', 'closing_tvl'])
    await windows(test);
  await windows('observed', [1, 2, 3]);
  await handover();
  await discovery();
  const stream = await migrated(container.url);
  try {
    seedRust(stream.url);
    runLib('solana::stream::tests::confirmed_replay_and_rate', stream.url);
  } finally {
    await stream.drop();
  }
  await positions();
  await handlers();
  await finalized();
  const refs = [POOLS[0], pools[0]].map((s) => Buffer.from(s.slice(2), 'hex'));
  const ts = await createTestDatabase(container.url, refs);
  try {
    const rust = await createTestDatabase(container.url, refs);
    try {
      if (ts.url === rust.url) throw new Error('Expected isolated databases');
      await seed(ts.owner);
      await seed(rust.owner);
      const referenceCache = await withCache((redis) => reference(ts.indexer, redis));
      const rustCache = await withCache((_redis, port) => {
        runRust('transaction', rust.url, port);
      });
      await compare(ts.owner, rust.owner);
      for (const key of new Set([...Object.keys(referenceCache), ...Object.keys(rustCache)])) {
        if (!isDeepStrictEqual(referenceCache[key], rustCache[key])) {
          console.error(key, referenceCache[key], rustCache[key]);
          throw Error('Reconciled cache differs');
        }
      }
      console.log('Reconciled Redis keys matched', Object.keys(rustCache).length);
    } finally {
      await rust.close();
    }
  } finally {
    await ts.close();
  }
} finally {
  await container.stop();
}
