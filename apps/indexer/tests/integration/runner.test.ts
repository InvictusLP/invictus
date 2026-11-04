import { createHeaderRing, type Header } from '@invictus/chains';
import { createChainId } from '@invictus/core';
import { getCheckpoint, moveCheckpoint, startCheckpoint } from '@invictus/db';
import { uniswapLogs } from '@invictus/protocols/tests';
import { sql } from 'kysely';
import { afterAll, describe, expect, inject, it } from 'vitest';
import config from '../../config.ts';
import { defaultAuditSettings } from '../../src/engine/audit/settings.ts';
import { defineChain, finality, follow, identity, time } from '../../src/engine/define.ts';
import { defaultFollowSettings } from '../../src/engine/follow/settings.ts';
import { seedSnapshot } from '../../src/engine/indexing/batch.ts';
import { buildRegistry } from '../../src/engine/registry.ts';
import { createRunner, type RunnerEvent } from '../../src/engine/runner.ts';
import { wallClock } from '../../src/engine/runtime/clock.ts';
import { databaseLease } from '../../src/engine/runtime/lease.ts';
import { defaultRuntimeSettings } from '../../src/engine/runtime/settings.ts';
import { createRejected } from '../../src/engine/sources/rejected.ts';
import { createSnapshot } from '../../src/engine/sources/snapshot.ts';
import { createSources } from '../../src/engine/sources/verify.ts';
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

/** A canonical chain of blocks that each hold one swap, which a test can reorganise. */
function fakeChain() {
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
      Array.from({ length: Math.max(0, Math.min(to, head) - from + 1) }, (_, i) => from + i).map((n) => ({
        address: template.log.address,
        topics: template.log.topics,
        data: template.log.data,
        blockNumber: `0x${n.toString(16)}`,
        blockHash: hashOf(n, forkOf(n)),
        transactionHash: `0x${pad(forkOf(n), 2)}${pad(n, 62)}`.replace(/^0x(..)/, '0x$1'),
        transactionIndex: '0x0',
        logIndex: '0x0',
      })),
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
  async function fresh(): Promise<TestDatabase> {
    const database = await createTestDatabase(inject('databaseUrl'), [Buffer.from(POOL.slice(2), 'hex')]);
    databases.push(database);
    await sql`UPDATE asset.tokens SET decimals = CASE token_id WHEN 1 THEN 18 ELSE 6 END`.execute(database.owner);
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

  /** Starts a runner on `chain` and returns what it reported and a way to stop it. */
  function start(
    database: TestDatabase,
    chain: ReturnType<typeof fakeChain>,
    holder: string,
    audited: boolean | { failFirstRead: true } = false,
  ) {
    const ring = createHeaderRing(64);
    const snapshot = createSnapshot();
    seedSnapshot(pairs, snapshot);
    snapshot.add(POOL, { pair: 'uniswap/v3', source: 'Pool' });
    const events: RunnerEvent[] = [];
    const stopping = new AbortController();
    let failures = typeof audited === 'object' ? 1 : 0;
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
        logs: async (query) => chain.logsIn(query.fromBlock, query.toBlock),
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
            if (failures-- > 0) throw new Error('the other operator is unavailable');
            return chain.logsIn(from, to);
          },
          // A transaction here is named by its block: `0x<fork><block>`.
          receiptBlock: async (tx: string) =>
            hashOf(Number.parseInt(tx.slice(4), 16), Number.parseInt(tx.slice(2, 4), 16)),
        },
      }),
      rejected: { size: () => 0, capacity: 10 },
      live: { run: async () => 1, command: async () => 0 },
      env: 'local',
      settings: {
        runtime: () => ({ ...defaultRuntimeSettings, leaseTtlMs: 3000, leaseRenewMs: 1000, leaseStopMs: 2000 }),
        follow: () => defaultFollowSettings,
        audit: () => ({ ...defaultAuditSettings, retryMs: 1000 }),
        publishConcurrency: () => 4,
        directoryRefreshMs: () => 1000,
      },
      clock: wallClock,
      report: (event) => events.push(event),
    });
    const done = run(CHAIN, stopping.signal);
    done.catch(() => undefined);
    return {
      events,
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
