import { createHeaderRing, type Header } from '@invictus/chains';
import type { InvictusEnv } from '@invictus/contracts/internal';
import { swapStreamKey, topicChannel } from '@invictus/contracts/internal';
import { createChainId } from '@invictus/core';
import { type LivePort, livePort } from '@invictus/data';
import { getCheckpoint, moveCheckpoint, startCheckpoint } from '@invictus/db';
import { uniswap } from '@invictus/protocols';
import { uniswapLogs } from '@invictus/protocols/tests';
import { Redis } from 'ioredis';
import { sql } from 'kysely';
import { encodeAbiParameters, encodeEventTopics } from 'viem';
import { afterAll, describe, expect, inject, it } from 'vitest';
import config from '../../config.ts';
import { openOwed } from '../../src/engine/audit/owed.ts';
import { defaultAuditSettings } from '../../src/engine/audit/settings.ts';
import { defineChain, finality, follow, identity, time } from '../../src/engine/define.ts';
import { defaultFollowSettings } from '../../src/engine/follow/settings.ts';
import { seedSnapshot } from '../../src/engine/indexing/batch.ts';
import type { IndexedEvent } from '../../src/engine/indexing/decode.ts';
import { buildRegistry } from '../../src/engine/registry.ts';
import { createRunner, type RunnerEvent } from '../../src/engine/runner.ts';
import { wallClock } from '../../src/engine/runtime/clock.ts';
import { databaseLease } from '../../src/engine/runtime/lease.ts';
import { defaultRuntimeSettings } from '../../src/engine/runtime/settings.ts';
import { createRejected } from '../../src/engine/sources/rejected.ts';
import { createSnapshot } from '../../src/engine/sources/snapshot.ts';
import { createSources } from '../../src/engine/sources/verify.ts';
import { loadDeployments, registerCreated } from '../../src/engine/store/register.ts';
import { CHAIN_NO, createTestDatabase, type TestDatabase } from './database.ts';

const CHAIN = createChainId('eip155:4663');
const START = 1000;
const FORK_BOUND = 6;
const found = uniswapLogs.find((entry) => entry.chain === CHAIN && entry.variant === 'v3' && entry.event === 'Swap');
if (found === undefined) throw new Error('no recorded Robinhood v3 swap');
const template = found;
const POOL = template.log.address.toLowerCase();
const key = { chainNo: CHAIN_NO, dataset: 'swaps', scope: '' };

const pad = (n: number, length: number) => n.toString(16).padStart(length, '0');
/** The hash of block `n` on fork `fork`: blocks of one fork link to each other, forks differ from the block they split. */
const hashOf = (n: number, fork: number) => `0x${pad(fork, 2)}${pad(n, 62)}`;

const factoryDeployment = uniswap.deployments.find((entry) => entry.variant === 'v3' && entry.chain === CHAIN);
if (factoryDeployment === undefined) throw new Error('no v3 deployment in uniswap.deployments');
const FACTORY = factoryDeployment.address;
const TOKENS = [`0x${'11'.repeat(20)}`, `0x${'22'.repeat(20)}`] as const;
/** The log the factory emits when it creates the pool the swaps are of, with the pool's tokens and a 0.3% fee. */
const creationLog = {
  topics: encodeEventTopics({
    abi: uniswap.v3.abi.factory,
    eventName: 'PoolCreated',
    args: { token0: TOKENS[0], token1: TOKENS[1], fee: 3000 },
  }) as string[],
  data: encodeAbiParameters([{ type: 'int24' }, { type: 'address' }], [60, POOL as `0x${string}`]),
};

/**
 * A canonical chain of blocks that each hold one swap, which a test can reorganise. With `creation`, the factory also
 * creates the pool in that block of fork 0, before the block's swap.
 */
function fakeChain(creation?: { block: number }) {
  const forks = new Map<number, number>();
  let head = START;
  const forkOf = (n: number) => forks.get(n) ?? 0;
  const header = (n: number): Header => ({
    number: n,
    hash: hashOf(n, forkOf(n)),
    parentHash: hashOf(n - 1, forkOf(n - 1)),
    logsBloom: `0x${'f'.repeat(512)}`,
    timestamp: 1_800_000_000 + n * 2,
  });
  return {
    head: () => head,
    forkOf,
    header,
    mine: (count: number) => {
      head += count;
    },
    /** Replaces the last `depth` blocks with ones of a new fork and mines `extra` more on top. */
    reorg: (depth: number, extra: number) => {
      const fork = Math.max(0, ...forks.values()) + 1;
      for (let n = head - depth + 1; n <= head + extra; n++) forks.set(n, fork);
      head += extra;
    },
    logsIn: (from: number, to: number) =>
      Array.from({ length: Math.max(0, Math.min(to, head) - from + 1) }, (_, i) => from + i).flatMap((n) => {
        // No swap of a pool before the block that creates it.
        if (creation !== undefined && n < creation.block) return [];
        const created = creation?.block === n && forkOf(n) === 0;
        const common = {
          blockNumber: `0x${n.toString(16)}`,
          blockHash: hashOf(n, forkOf(n)),
          transactionHash: `0x${pad(forkOf(n), 2)}${pad(n, 62)}`.replace(/^0x(..)/, '0x$1'),
          transactionIndex: '0x0',
        };
        const swap = {
          address: template.log.address,
          topics: template.log.topics,
          data: template.log.data,
          ...common,
          logIndex: created ? '0x1' : '0x0',
        };
        return created ? [{ address: FACTORY, ...creationLog, ...common, logIndex: '0x0' }, swap] : [swap];
      }),
  };
}

const module = defineChain({
  id: CHAIN,
  follow: follow.range({ coalesceMs: 5, maxSpan: 5 }),
  finality: finality.depth({ forkBound: FORK_BOUND }),
  time: time.headerSeconds(),
  identity: identity.logIndex(),
  audit: { lag: 1 },
});

describe('the runner on a chain that reorganises, against Postgres', () => {
  const registry = buildRegistry(config);
  const pairs = registry.pairsOf(CHAIN).filter((pair) => pair.variant.name === 'v3');
  const databases: TestDatabase[] = [];

  /** A database of its own, with the pool and its tokens' decimals, and a checkpoint at the start block. */
  async function fresh(registered = true, decimals = true): Promise<TestDatabase> {
    const database = await createTestDatabase(
      inject('databaseUrl'),
      registered ? [Buffer.from(POOL.slice(2), 'hex')] : [],
    );
    databases.push(database);
    if (decimals) await fillDecimals(database);
    await startCheckpoint(database.indexer, key);
    await moveCheckpoint(database.indexer, key, {
      expect: 0n,
      block: BigInt(START),
      hash: Buffer.from(hashOf(START, 0).slice(2), 'hex'),
    });
    return database;
  }

  afterAll(async () => {
    await Promise.all(databases.map((database) => database.close()));
  });

  const fillDecimals = (database: TestDatabase) =>
    sql`UPDATE asset.tokens SET decimals = CASE token_id WHEN 1 THEN 18 ELSE 6 END`.execute(database.owner);

  /** Starts a runner on `chain` and returns what it reported and a way to stop it. */
  function start(
    database: TestDatabase,
    chain: ReturnType<typeof fakeChain>,
    holder: string,
    audited: boolean | { failFirstRead: true } | { orphanFirstRead: true } | { operator: { down: boolean } } = false,
    known = true,
    liveOf?: { port: LivePort; env: InvictusEnv },
    options: { auditSpan?: number; skipFollowBlock?: number } = {},
  ) {
    const ring = createHeaderRing(64);
    const snapshot = createSnapshot();
    seedSnapshot(pairs, snapshot);
    if (known) snapshot.add(POOL, { pair: 'uniswap/v3', source: 'Pool' });
    const events: RunnerEvent[] = [];
    const scripts: { script: string; args: readonly string[] }[] = [];
    const stopping = new AbortController();
    const operator = typeof audited === 'object' && 'operator' in audited ? audited.operator : undefined;
    let failures = typeof audited === 'object' && 'failFirstRead' in audited ? 1 : 0;
    let orphanReads = typeof audited === 'object' && 'orphanFirstRead' in audited ? 1 : 0;
    const read = (n: number) => {
      const header = chain.header(n);
      ring.add(header);
      return header;
    };
    const run = createRunner({
      chainNo: CHAIN_NO,
      module,
      pairs,
      db: database.indexer,
      lease: databaseLease(database.indexer, { kind: 'indexer', scope: 'robinhood', holder }),
      reads: {
        head: async () => read(chain.head()),
        header: async (n) => read(n),
        logs: async (query) =>
          chain
            .logsIn(query.fromBlock, query.toBlock)
            .filter((log) => Number(BigInt(log.blockNumber)) !== options.skipFollowBlock),
      },
      ring,
      ringSize: 64,
      snapshot,
      sources: createSources({
        snapshot,
        rejected: createRejected({ cap: 10, ttlMs: 1000 }),
        candidates: [],
        batch: 10,
        concurrency: 1,
        queue: 0,
        now: Date.now,
      }),
      ...(audited && {
        audit: {
          logs: async (from: number, to: number) => {
            if (operator?.down || failures-- > 0) throw new Error('the other operator is unavailable');
            const logs = chain.logsIn(from, to);
            return orphanReads-- > 0
              ? logs.map((log) => ({
                  ...log,
                  blockHash: hashOf(Number(BigInt(log.blockNumber)), 99),
                  transactionHash: hashOf(Number(BigInt(log.blockNumber)), 99),
                }))
              : logs;
          },
          // A transaction here is named by its block: `0x<fork><block>`.
          receiptBlock: async (tx: string) =>
            hashOf(Number.parseInt(tx.slice(4), 16), Number.parseInt(tx.slice(2, 4), 16)),
        },
      }),
      rejected: { size: () => 0, capacity: 10 },
      live: liveOf?.port ?? {
        run: async (script, _keys, args) => {
          scripts.push({ script, args });
          return 1;
        },
        command: async () => 0,
        pipeline: async (calls) =>
          calls.map((call) => {
            if (!('script' in call)) return 0;
            scripts.push({ script: call.script, args: call.args });
            return 1;
          }),
      },
      env: liveOf?.env ?? 'local',
      settings: {
        runtime: () => ({ ...defaultRuntimeSettings, leaseTtlMs: 3000, leaseRenewMs: 1000, leaseStopMs: 2000 }),
        follow: () => defaultFollowSettings,
        audit: () => ({ ...defaultAuditSettings, retryMs: 1000, span: options.auditSpan ?? defaultAuditSettings.span }),
        publishConcurrency: () => 4,
        swapStream: () => ({ length: 100, ttlSeconds: 3600 }),
        directoryRefreshMs: () => 1000,
      },
      clock: wallClock,
      report: (event) => events.push(event),
    });
    const done = run(CHAIN, stopping.signal);
    done.catch(() => undefined);
    return {
      events,
      scripts,
      done,
      stop: () => {
        stopping.abort();
        return done;
      },
    };
  }

  const waitFor = async (condition: () => Promise<boolean>, what: string) => {
    for (let i = 0; i < 400; i++) {
      if (await condition()) return;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    throw new Error(`timed out waiting for ${what}`);
  };
  const atHead = (database: TestDatabase, chain: ReturnType<typeof fakeChain>) => async () => {
    const cp = await getCheckpoint(database.indexer, key);
    return (
      cp?.cursor_block === String(chain.head()) &&
      `0x${cp.cursor_hash?.toString('hex')}` === hashOf(chain.head(), chain.forkOf(chain.head()))
    );
  };
  const stored = async (database: TestDatabase) =>
    (
      await database.owner
        .selectFrom('market.swaps')
        .select(['block_number', 'block_hash'])
        .orderBy('block_number')
        .execute()
    ).map((row) => [Number(row.block_number), `0x${row.block_hash.toString('hex')}`]);
  const canonical = (chain: ReturnType<typeof fakeChain>) =>
    Array.from({ length: chain.head() - START }, (_, i) => chain.header(START + 1 + i)).map((h) => [h.number, h.hash]);

  it('follows to the head, survives reorgs of depth 1 and 3, and halts past the fork bound', async () => {
    const database = await fresh();
    const chain = fakeChain();
    chain.mine(12);
    const runner = start(database, chain, 'a');
    await waitFor(atHead(database, chain), 'the head');
    expect(await stored(database)).toEqual(canonical(chain));

    for (const depth of [1, 3]) {
      chain.reorg(depth, 2);
      await waitFor(atHead(database, chain), `the head after a reorg of ${depth}`);
      expect(await stored(database)).toEqual(canonical(chain));
    }
    expect(runner.events.flatMap((event) => (event.type === 'reorg' ? [event.depth] : []))).toEqual([1, 3]);
    // Each reorg trimmed the pool's published swaps of the blocks above the fork point and reset its watchers.
    expect(runner.scripts.filter(({ script }) => script.includes('XRANGE')).map(({ args }) => args[1])).toEqual([
      `${START + 12}-0`,
      `${START + 14 - 3 + 1}-0`,
    ]);

    // A reorg past the fork bound: no block we committed is canonical, so the runner stops with the reason.
    chain.reorg(FORK_BOUND + 3, 1);
    await expect(runner.done).rejects.toThrow('no committed block');
  }, 120_000);

  it('hands the chain to a standby process when the holder stops, and that one continues from the checkpoint', async () => {
    const database = await fresh();
    const chain = fakeChain();
    chain.mine(5);
    const first = start(database, chain, 'x');
    await waitFor(atHead(database, chain), 'the first holder to follow');
    const second = start(database, chain, 'y');
    chain.mine(2);
    await waitFor(atHead(database, chain), 'the first holder to follow on');
    expect(second.events.filter((event) => event.type === 'batch')).toEqual([]);
    await first.stop();
    chain.mine(3);
    await waitFor(atHead(database, chain), 'the standby to take over');
    expect(second.events.some((event) => event.type === 'batch')).toBe(true);
    expect(await stored(database)).toEqual(canonical(chain));
    await second.stop();
  }, 120_000);

  it('publishes again at the next start the swaps a failed publish left after the commit, once', async () => {
    const database = await fresh();
    const chain = fakeChain();
    chain.mine(4);
    // A Redis that refuses the swap stream: the batch commits, its publish fails, and the runner stops.
    const refusing: LivePort = {
      run: async (script) => {
        if (script.includes('XADD')) throw new Error('redis refused the swaps');
        return 1;
      },
      command: async () => 0,
      pipeline: async (calls) => calls.map(() => 0),
    };
    const broken = start(database, chain, 'a', false, true, { port: refusing, env: 'staging' });
    await expect(broken.done).rejects.toThrow('redis refused the swaps');

    const redis = new Redis(inject('redisUrl'));
    const real: LivePort = livePort(redis);
    // Subscribe to the pool's topic before the restart, so what the recovery announces is seen.
    const announced: string[] = [];
    const subscriber = new Redis(inject('redisUrl'));
    subscriber.on('message', (_channel, message) => {
      const body = JSON.parse(message) as { writer: string; swaps?: { id: string }[] };
      if (body.writer === 'swaps') announced.push(...(body.swaps ?? []).map((swap) => swap.id));
    });
    await subscriber.subscribe(topicChannel('staging', 'pool/1'));
    const restarted = start(database, chain, 'b', false, true, { port: real, env: 'staging' });
    const swaps = await database.owner.selectFrom('market.swaps').select(['block_number', 'event_index']).execute();
    const expected = swaps.map((row) => `${row.block_number}-${row.event_index}`).sort();
    expect(expected.length).toBeGreaterThan(0);
    await waitFor(async () => (await redis.xlen(swapStreamKey('staging', '1'))) >= expected.length, 'the swaps');
    const held = (await redis.xrange(swapStreamKey('staging', '1'), '-', '+')).map(([id]) => id).sort();
    expect(held).toEqual(expected);
    // Each recovered swap is announced on the topic, and once.
    await waitFor(async () => announced.length >= expected.length, 'the announcements');
    await restarted.stop();
    expect([...announced].sort()).toEqual(expected);
    subscriber.disconnect();
    redis.disconnect();
  }, 120_000);

  it('brings back a swap the flush missed, through the audit and the flush', async () => {
    const database = await fresh();
    const chain = fakeChain();
    chain.mine(8);
    const first = start(database, chain, 'p');
    await waitFor(atHead(database, chain), 'the head');
    await first.stop();
    await database.owner
      .deleteFrom('market.swaps')
      .where('block_number', '=', String(START + 3))
      .execute();
    expect(await stored(database)).toHaveLength(7);

    const second = start(database, chain, 'q', true);
    // The audit stays `lag` blocks behind the head, so it reaches the missing block once the chain moves on.
    chain.mine(2);
    await waitFor(async () => (await stored(database)).length === 10, 'the audit to repair the swap');
    expect(await stored(database)).toEqual(canonical(chain));
    expect(second.events.find((event) => event.type === 'audit')).toMatchObject({ repaired: 1, removed: 0 });
    await second.stop();
  }, 120_000);

  it('retries orphaned audit evidence without writing it, then repairs from canonical evidence', async () => {
    const database = await fresh();
    const chain = fakeChain();
    chain.mine(8);
    const first = start(database, chain, 'orphan-before');
    await waitFor(atHead(database, chain), 'the head');
    await first.stop();
    await database.owner
      .deleteFrom('market.swaps')
      .where('block_number', '=', String(START + 3))
      .execute();

    const second = start(database, chain, 'orphan-after', { orphanFirstRead: true });
    chain.mine(1); // Move past the audit lag so the restart range becomes due.
    await waitFor(async () => second.events.some((event) => event.type === 'audit-failed'), 'orphan rejection');
    expect(await stored(database)).toHaveLength(8);
    expect(second.events.some((event) => event.type === 'audit' && event.repaired > 0)).toBe(false);
    await waitFor(async () => (await stored(database)).length === 9, 'canonical retry');
    expect(await stored(database)).toEqual(canonical(chain));
    await second.stop();
  }, 120_000);

  it('removes a stored swap the chain does not hold once past the reorg window, and only then', async () => {
    const database = await fresh();
    const chain = fakeChain();
    chain.mine(12);
    const first = start(database, chain, 'p');
    await waitFor(atHead(database, chain), 'the head');
    await first.stop();
    // A swap of a block that never was canonical: the same transaction, but in a block of another fork.
    const stale = (block: number) =>
      sql`INSERT INTO market.swaps
        SELECT (jsonb_populate_record(NULL::market.swaps, to_jsonb(s) || jsonb_build_object(
          'block_hash', ${`\\x${hashOf(block, 1).slice(2)}`}::text, 'event_index', s.event_index + 1))).*
        FROM market.swaps s WHERE block_number = ${String(block)}::bigint`.execute(database.owner);
    await stale(START + 6);
    await stale(START + 12);
    expect(await stored(database)).toHaveLength(14);

    const second = start(database, chain, 'q', true);
    chain.mine(2);
    // The swap in the old part is gone; the one inside the reorg window stays and is reported as held.
    await waitFor(
      async () => (await stored(database)).length === 15 && second.events.some((event) => event.type === 'audit'),
      'the audit to remove the swap past the reorg window',
    );
    expect(await stored(database)).toEqual(
      [...canonical(chain), [START + 12, hashOf(START + 12, 1)]].sort((a, b) => Number(a[0]) - Number(b[0])),
    );
    const audits = second.events.filter((event) => event.type === 'audit');
    expect(audits.some((event) => event.removed === 1)).toBe(true);
    expect(audits.some((event) => event.held === 1)).toBe(true);

    // Once the chain is a reorg window past it, the held swap is audited again and removed.
    chain.mine(8);
    await waitFor(
      async () => JSON.stringify(await stored(database)) === JSON.stringify(canonical(chain)),
      'the held swap to be removed after it left the reorg window',
    );
    await second.stop();
  }, 120_000);

  it('retries a committed audit cache repair after Redis fails, even outside the startup window', async () => {
    const database = await fresh();
    const chain = fakeChain();
    chain.mine(12);
    const first = start(database, chain, 'cache-first');
    await waitFor(atHead(database, chain), 'the head');
    await first.stop();
    const block = START + 6;
    await sql`INSERT INTO market.swaps
      SELECT (jsonb_populate_record(NULL::market.swaps, to_jsonb(s) || jsonb_build_object(
        'block_hash', ${`\\x${hashOf(block, 1).slice(2)}`}::text, 'event_index', s.event_index + 1))).*
      FROM market.swaps s WHERE block_number = ${String(block)}::bigint`.execute(database.owner);
    const redis = new Redis(inject('redisUrl'));
    const subscriber = new Redis(inject('redisUrl'));
    const port = livePort(redis);
    const stream = swapStreamKey('staging', '1');
    await redis.del(stream);
    await redis.xadd(
      stream,
      `${block}-1`,
      'json',
      JSON.stringify({
        id: `${block}-1`,
        time: chain.header(block).timestamp,
        amount0: '1',
        amount1: '-1',
        txHash: hashOf(block, 0),
        sender: null,
      }),
    );
    const resets: string[] = [];
    subscriber.on('message', (_channel, message) => {
      if ((JSON.parse(message) as { writer: string }).writer === 'reset') resets.push(message);
    });
    await subscriber.subscribe(topicChannel('staging', 'pool/1'));
    const broken = start(database, chain, 'cache-broken', true, true, {
      env: 'staging',
      port: {
        ...port,
        pipeline: async (calls) => {
          if (calls.some((call) => 'words' in call && call.words[0] === 'PUBLISH'))
            throw new Error('reset unavailable');
          return port.pipeline(calls);
        },
      },
    });
    chain.mine(1); // The queued range must be behind the auditor's lag before it can be checked.
    await expect(broken.done).rejects.toThrow('reset unavailable');
    expect((await sql`SELECT * FROM market.pool_invalidations`.execute(database.owner)).rows).toHaveLength(1);
    expect(await stored(database)).toEqual(canonical(chain));
    const recovered = start(database, chain, 'cache-recovered', false, true, { port, env: 'staging' });
    await waitFor(async () => resets.length > 0, 'the retried reset');
    await recovered.stop();
    const expected = await database.owner.selectFrom('market.swaps').select(['block_number', 'event_index']).execute();
    expect((await redis.xrange(stream, '-', '+')).map(([id]) => id).sort()).toEqual(
      expected.map((row) => `${row.block_number}-${row.event_index}`).sort(),
    );
    expect((await sql`SELECT * FROM market.pool_invalidations`.execute(database.owner)).rows).toHaveLength(0);
    subscriber.disconnect();
    redis.disconnect();
  }, 120_000);

  it('audits a held swap again after a restart, however far the chain moved while the other operator was down', async () => {
    const database = await fresh();
    const chain = fakeChain();
    chain.mine(12);
    const first = start(database, chain, 'p');
    await waitFor(atHead(database, chain), 'the head');
    await first.stop();
    // A swap of a block that never was canonical, inside the reorg window of the next run.
    await sql`INSERT INTO market.swaps
      SELECT (jsonb_populate_record(NULL::market.swaps, to_jsonb(s) || jsonb_build_object(
        'block_hash', ${`\\x${hashOf(START + 12, 1).slice(2)}`}::text, 'event_index', s.event_index + 1))).*
      FROM market.swaps s WHERE block_number = ${String(START + 12)}::bigint`.execute(database.owner);

    const operator = { down: false };
    const second = start(database, chain, 'q', { operator });
    chain.mine(2);
    await waitFor(
      async () => second.events.some((event) => event.type === 'audit' && event.held === 1),
      'the swap to be held inside the reorg window',
    );
    // The other operator goes down and the chain moves a reorg window past the swap: the run cannot remove it.
    operator.down = true;
    chain.mine(2 * FORK_BOUND);
    await waitFor(
      async () => second.events.some((event) => event.type === 'audit-failed') && (await atHead(database, chain)()),
      'the audit to fail while the chain moves on',
    );
    await second.stop();
    expect(await stored(database)).toHaveLength(canonical(chain).length + 1);

    // The restarted run's own start range no longer reaches the swap; what the first run left owed does.
    const third = start(database, chain, 'r', true);
    await waitFor(
      async () => JSON.stringify(await stored(database)) === JSON.stringify(canonical(chain)),
      'the owed swap to be removed after the restart',
    );
    await third.stop();
  }, 120_000);

  it('serves restored work alongside waiting work during catch-up with a smaller audit span', async () => {
    const database = await fresh();
    const chain = fakeChain();
    chain.mine(20);
    const first = start(database, chain, 'fair-seed');
    await waitFor(atHead(database, chain), 'the seed head');
    await first.stop();
    const owed = await openOwed(database.indexer, CHAIN_NO);
    await owed.save(START + 1);
    chain.mine(100);
    const second = start(database, chain, 'fair', true, true, undefined, { auditSpan: 1 });
    try {
      await waitFor(async () => second.events.filter((event) => event.type === 'audit').length >= 20, 'twenty audits');
      const audits = second.events.filter((event) => event.type === 'audit').slice(0, 20);
      expect(audits.some((event) => event.from === START + 1)).toBe(true);
      expect(audits.some((event) => event.from > START + 20)).toBe(true);
      expect(audits.every((event) => event.to === event.from)).toBe(true);
    } finally {
      await second.stop();
    }
  }, 120_000);

  it('persists the waiting suffix before a repair fails after the follow checkpoint advances', async () => {
    const database = await fresh();
    const chain = fakeChain();
    chain.mine(20);
    const first = start(database, chain, 'owed-seed');
    await waitFor(atHead(database, chain), 'the seed head');
    await first.stop();
    await (await openOwed(database.indexer, CHAIN_NO)).save(null);
    const missed = START + 14;
    await sql`DELETE FROM market.swaps WHERE block_number = ${String(missed)}::bigint`.execute(database.owner);
    // Only the repair inserts this block: the follower deliberately misses its log.
    await sql`CREATE FUNCTION market.reject_repair() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN IF NEW.block_number = 1014 THEN RAISE EXCEPTION 'repair failed'; END IF; RETURN NEW; END $$`.execute(
      database.owner,
    );
    await sql`CREATE TRIGGER reject_repair BEFORE INSERT ON market.swaps
      FOR EACH ROW EXECUTE FUNCTION market.reject_repair()`.execute(database.owner);
    const second = start(database, chain, 'owed-fail', true, true, undefined, {
      auditSpan: 1,
      skipFollowBlock: START + 21,
    });
    chain.mine(20);
    await expect(second.done).rejects.toThrow('repair failed');
    const saved = (await openOwed(database.indexer, CHAIN_NO)).block;
    expect(saved).not.toBeNull();
    expect(saved).toBeLessThanOrEqual(missed);
    await sql`DROP TRIGGER reject_repair ON market.swaps`.execute(database.owner);
    // Following without the auditor moves the ordinary restart window beyond the missed suffix.
    chain.mine(20);
    const third = start(database, chain, 'owed-advance');
    await waitFor(atHead(database, chain), 'the advanced head');
    await third.stop();
    const fourth = start(database, chain, 'owed-restart', true);
    try {
      await waitFor(async () => {
        const blocks = (await stored(database)).map((swap) => swap[0]);
        return blocks.includes(missed) && blocks.includes(START + 21);
      }, 'the missed swap after restart');
    } finally {
      await fourth.stop();
    }
  }, 120_000);

  describe('with the pool created on the chain', () => {
    const CREATED = START + 3;
    const created = async (database: TestDatabase) =>
      (
        await sql<{ tick_spacing: number; fee_ppb: string; created_block: string }>`
          SELECT tick_spacing, fee_ppb::text AS fee_ppb, created_block::text AS created_block FROM market.pools`.execute(
          database.owner,
        )
      ).rows;

    it('registers the pool from its creation event and stores its swaps, once however often it is registered', async () => {
      const database = await fresh(false);
      const chain = fakeChain({ block: CREATED });
      chain.mine(5);
      const runner = start(database, chain, 'c', false, false);
      await waitFor(atHead(database, chain), 'the head');
      await runner.stop();

      expect(await created(database)).toEqual([
        expect.objectContaining({ tick_spacing: 60, fee_ppb: '3000000', created_block: String(CREATED) }),
      ]);
      expect(await stored(database)).toEqual(canonical(chain).filter(([block]) => (block as number) >= CREATED));
      const state = await database.owner.selectFrom('market.pool_state').select('pool_id').execute();
      expect(state).toHaveLength(1);

      // The same creation again writes nothing: one pool, one pair, the same swaps.
      const swaps = (await stored(database)).length;
      const again = await registerCreated(
        database.indexer,
        CHAIN,
        CHAIN_NO,
        await loadDeployments(database.indexer, CHAIN_NO),
        [
          {
            pool: POOL,
            info: {
              token0: { kind: 'address', value: TOKENS[0] },
              token1: { kind: 'address', value: TOKENS[1] },
              feePpb: 3_000_000n,
              tickSpacing: 60,
            },
            event: { emitter: FACTORY.toLowerCase(), pair: 'uniswap/v3', block: CREATED, timeMs: 0 } as IndexedEvent,
          },
        ],
      );
      expect(again).toEqual({ registered: 0, refused: [] });
      expect(await created(database)).toHaveLength(1);
      expect((await sql`SELECT 1 FROM market.pairs`.execute(database.owner)).rows).toHaveLength(1);
      expect(await stored(database)).toHaveLength(swaps);
    }, 120_000);

    it('stores the swaps of a pool whose decimals are unknown and folds its candles when they are filled', async () => {
      const candlesOf = async (database: TestDatabase) =>
        (
          await sql`
            SELECT resolution, bucket, open, high, low, close, volume0, volume1, trades FROM market.candles_ltf
            UNION ALL
            SELECT resolution, bucket, open, high, low, close, volume0, volume1, trades FROM market.candles_htf
            ORDER BY 1, 2`.execute(database.owner)
        ).rows;
      const index = async (decimals: boolean) => {
        const database = await fresh(false, decimals);
        const chain = fakeChain({ block: CREATED });
        chain.mine(5);
        const runner = start(database, chain, decimals ? 'e' : 'f', false, false);
        await waitFor(atHead(database, chain), 'the head');
        return { database, chain, runner };
      };

      const known = await index(true);
      await known.runner.stop();
      const reference = await candlesOf(known.database);
      expect(reference.length).toBeGreaterThan(0);

      const waiting = await index(false);
      // Every swap is stored while the decimals are unknown; no candle can be priced yet.
      expect(await stored(waiting.database)).toEqual(
        canonical(waiting.chain).filter(([block]) => (block as number) >= CREATED),
      );
      expect(await candlesOf(waiting.database)).toEqual([]);

      await fillDecimals(waiting.database);
      await waitFor(async () => (await candlesOf(waiting.database)).length === reference.length, 'the candles');
      await waiting.runner.stop();
      expect(await candlesOf(waiting.database)).toEqual(reference);
      expect(waiting.runner.events.find((event) => event.type === 'refold')).toMatchObject({ pools: 1, swaps: 3 });
    }, 120_000);

    it('folds the candles an earlier process left unfolded when the decimals were filled while it was down', async () => {
      const count = async (database: TestDatabase) =>
        Number(
          (await sql<{ n: number }>`SELECT count(*)::int AS n FROM market.candles_ltf`.execute(database.owner)).rows[0]
            ?.n,
        );
      const run = async (database: TestDatabase, chain: ReturnType<typeof fakeChain>, holder: string) => {
        const runner = start(database, chain, holder, false, false);
        await waitFor(atHead(database, chain), 'the head');
        return runner;
      };
      const chain = fakeChain({ block: CREATED });
      chain.mine(5);

      const known = await fresh(false);
      await (await run(known, chain, 'h')).stop();
      const expected = await count(known);
      expect(expected).toBeGreaterThan(0);

      const database = await fresh(false, false);
      await (await run(database, chain, 'i')).stop();
      expect(await count(database)).toBe(0);
      await fillDecimals(database);

      const second = await run(database, chain, 'j');
      await waitFor(async () => (await count(database)) === expected, 'the candles');
      await second.stop();
      expect(second.events.find((event) => event.type === 'refold')).toMatchObject({ pools: 1, swaps: 3 });
    }, 120_000);

    it('removes the pool and its rows when a reorg takes its creation', async () => {
      const database = await fresh(false);
      const chain = fakeChain({ block: CREATED });
      chain.mine(5);
      const runner = start(database, chain, 'd', false, false);
      await waitFor(atHead(database, chain), 'the head');
      expect(await created(database)).toHaveLength(1);

      chain.reorg(chain.head() - CREATED + 1, 2);
      await waitFor(atHead(database, chain), 'the head after the reorg');
      await runner.stop();
      expect(await created(database)).toEqual([]);
      expect(await stored(database)).toEqual([]);
      expect(await database.owner.selectFrom('market.pool_state').select('pool_id').execute()).toEqual([]);
    }, 120_000);
  });

  it('keeps following when the other operator cannot be read, and audits the range again after the wait', async () => {
    const database = await fresh();
    const chain = fakeChain();
    chain.mine(8);
    const first = start(database, chain, 'r');
    await waitFor(atHead(database, chain), 'the head');
    await first.stop();
    await database.owner
      .deleteFrom('market.swaps')
      .where('block_number', '=', String(START + 3))
      .execute();

    const second = start(database, chain, 's', { failFirstRead: true });
    chain.mine(2);
    await waitFor(async () => (await stored(database)).length === 10, 'the audit to repair the swap after its retry');
    expect(second.events.find((event) => event.type === 'audit-failed')).toMatchObject({ retryInMs: 1000 });
    expect(await stored(database)).toEqual(canonical(chain));
    await second.stop();
  }, 120_000);
});
