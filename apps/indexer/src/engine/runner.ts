import type { HeaderRing, RawLog } from '@invictus/chains';
import { CANDLE_INTERVALS } from '@invictus/contracts';
import { candleKey, type InvictusEnv, poolKey } from '@invictus/contracts/internal';
import { type LivePort, rollbackSwaps, type SwapStreamBounds } from '@invictus/data';
import { type DB, moveCheckpoint, startCheckpoint } from '@invictus/db';
import type { Kysely } from 'kysely';
import { sql } from 'kysely';
import { identityOf, type StoredEvent } from './audit/compare.ts';
import { repairTimes } from './audit/headers.ts';
import { openOwed } from './audit/owed.ts';
import { type AuditRange, createAuditQueue } from './audit/queue.ts';
import { auditRange, type RangeAudit } from './audit/range.ts';
import type { AuditSettings } from './audit/settings.ts';
import { type ChainModule, type ChainRead, emptyDraft, type PoolDraft } from './define.ts';
import { type ChainReads, createRangeFollower } from './follow/range.ts';
import type { FollowSettings } from './follow/settings.ts';
import { indexBatch } from './indexing/batch.ts';
import { type BatchOutput, createBatchContext } from './indexing/context.ts';
import { topicsOf } from './indexing/topics.ts';
import { reconcileLive } from './publish/reconcile.ts';
import { publishSwapsAndCandles } from './publish/swaps.ts';
import { publishWarm } from './publish/warm.ts';
import type { Registry } from './registry.ts';
import { type CommittedBlock, createCommitted } from './reorg/committed.ts';
import { findFork, type HashesAt } from './reorg/fork.ts';
import { type LeasePort, takeCheckpoint, withLease } from './runtime/lease.ts';
import type { RuntimeSettings } from './runtime/settings.ts';
import { type ChainState, initialState, isReady, next, type Signal } from './runtime/state.ts';
import type { Clock, Runner } from './runtime/supervisor.ts';
import type { Snapshot } from './sources/snapshot.ts';
import type { Sources } from './sources/verify.ts';
import { loadDirectory } from './store/directory.ts';
import { decimalsOf, flush, type PoolDirectory } from './store/flush.ts';
import { loadDrafts } from './store/load.ts';
import { owedPools, refoldCandles } from './store/refold.ts';
import { loadDeployments, registerCreated } from './store/register.ts';
import { removeSwaps } from './store/remove.ts';
import { rollback } from './store/rollback.ts';

const DATASET = 'swaps';
/** Pools whose swaps are written; the rest are counted and skipped until they have a row with known decimals. */
type Scoped = { output: ReturnType<ReturnType<typeof createBatchContext>['output']>; skipped: number };

/** What a running chain reports; the composition root turns these into logs and metrics. */
export type RunnerEvent =
  | Readonly<{ type: 'state'; from: ChainState; to: ChainState }>
  | Readonly<{
      type: 'batch';
      from: number;
      to: number;
      swaps: number;
      skipped: number;
      quarantined: number;
      /** Pools whose creation event the registry refused. */
      refused: number;
      lagBlocks: number;
      flushMs: number;
    }>
  | Readonly<{ type: 'reorg'; depth: number; to: number; pools: number }>
  | Readonly<{
      type: 'audit';
      from: number;
      to: number;
      repaired: number;
      removed: number;
      held: number;
      unsettled: number;
    }>
  | Readonly<{ type: 'refold'; pools: number; swaps: number }>
  | Readonly<{ type: 'audit-moved'; range: AuditRange; moved: number }>
  | Readonly<{ type: 'audit-failed'; from: number; to: number; retryInMs: number }>
  | Readonly<{ type: 'structures'; sizes: readonly { name: string; size: number; capacity: number }[] }>;

export type RunnerDeps = Readonly<{
  chainNo: number;
  module: ChainModule;
  pairs: Registry['pairs'];
  db: Kysely<DB>;
  lease: LeasePort;
  reads: ChainReads;
  read?: ChainRead;
  ring: HeaderRing;
  /** The ring size; a range must fit in it. */
  ringSize: number;
  snapshot: Snapshot;
  sources: Sources;
  /** The rejected-address cache's size and capacity, for the structure report. */
  rejected: Readonly<{ size(): number; capacity: number }>;
  live: LivePort;
  env: InvictusEnv;
  /** Another operator's answers for the audit; absent leaves the audit off. */
  audit?: Pick<RangeAudit, 'logs' | 'receiptBlock'>;
  settings: Readonly<{
    runtime: () => RuntimeSettings;
    follow: () => FollowSettings;
    audit: () => AuditSettings;
    /** Pools published concurrently after a flush. */
    publishConcurrency: () => number;
    /** What a pool's swap stream keeps for its live topic. */
    swapStream: () => SwapStreamBounds;
    /** The shortest wait before the pool directory is read again for a pool it lacks. */
    directoryRefreshMs: () => number;
  }>;
  clock: Clock;
  report: (event: RunnerEvent) => void;
}>;

const hex = (hash: string): Buffer => Buffer.from(hash.slice(2), 'hex');

/**
 * The keys a log's pool may have: the emitter (a contract pool), or the emitter with the id in the first indexed topic
 * (a pool inside a singleton manager). The handlers need a draft for the pool before they run; a key no handler uses is
 * never read.
 */
const poolKeysOf = (log: RawLog): string[] => {
  const emitter = log.address.toLowerCase();
  return log.topics[1] === undefined ? [emitter] : [emitter, `${emitter}:${log.topics[1].toLowerCase()}`];
};

/** The pools of `output` that have a directory row; a swap of another pool is counted, not written. */
function scoped(output: Scoped['output'], directory: PoolDirectory): Scoped {
  const swaps = output.swaps.filter((swap) => directory.has(swap.pool));
  const touched = new Map([...output.touched].filter(([pool]) => directory.has(pool)));
  const liquidity = output.liquidity.filter((change) => directory.has(change.pool));
  return {
    output: { ...output, swaps, liquidity, touched },
    skipped: (output.skippedSwaps ?? 0) + output.swaps.length - swaps.length,
  };
}

/**
 * Runs one chain under its lease until the signal aborts or the lease is lost. Per batch: the range after the checkpoint
 * is read and linked to it by parent hash (a break is a reorg: the fork point is searched among the blocks we
 * committed and the store rolled back); its logs are decoded and run through the handlers; the swaps, candles, pool
 * state and checkpoint are written in one transaction; the touched pools are published after the commit; the flushed
 * range joins the audit queue. Everything it holds in memory is bounded and reported after each batch.
 */
export function createRunner(deps: RunnerDeps): Runner {
  const { chainNo, module, pairs, db, reads, ring, snapshot, sources, live, env, clock, report } = deps;
  if (module.finality.kind !== 'depth' || module.follow.kind !== 'range')
    throw new Error('this runner follows by range and finalises by depth');
  const { forkBound } = module.finality;
  const { coalesceMs, maxSpan } = module.follow;
  const key = { chainNo, dataset: DATASET, scope: '' };
  const topics = topicsOf(pairs);

  /**
   * The canonical hash of each height. A height above the chain's head has none (the chain may have reorganised to a
   * shorter one) and is left out; a header that cannot be read is not a missing block, so the failure ends the search
   * and the supervisor starts again.
   */
  const hashesAt: HashesAt = async (heights) => {
    const head = (await reads.head()).number;
    const headers = await Promise.all(heights.filter((height) => height <= head).map((height) => reads.header(height)));
    return new Map(headers.map((header) => [header.number, header.hash] as const));
  };

  return async (_chain, signal) => {
    const outcome = await withLease(deps.lease, clock, deps.settings.runtime, signal, async (owned) => {
      let state = initialState;
      const feed = (signalToReducer: Signal) => {
        const after = next(state, signalToReducer, maxSpan);
        if (after.kind !== state.kind || after.feed !== state.feed) report({ type: 'state', from: state, to: after });
        state = after;
      };

      await startCheckpoint(db, key);
      let cp = await takeCheckpoint(db, key);
      const committed = createCommitted(forkBound);
      const recent = await sql<{ block_number: string; block_hash: Buffer }>`
        SELECT DISTINCT block_number, block_hash FROM market.swaps
        WHERE chain_no = ${chainNo} AND block_number > ${(cp.block - BigInt(forkBound)).toString()}::bigint
        ORDER BY block_number`.execute(db);
      for (const row of recent.rows) committed.record(Number(row.block_number), `0x${row.block_hash.toString('hex')}`);
      if (cp.hash !== null) committed.record(Number(cp.block), `0x${cp.hash.toString('hex')}`);

      if (cp.hash === null) {
        // A chain never followed starts at its head; the history before it is a backfill's.
        const head = await reads.head();
        await moveCheckpoint(db, key, { expect: cp.revision, block: BigInt(head.number), hash: hex(head.hash) });
        cp = { block: BigInt(head.number), hash: hex(head.hash), revision: cp.revision + 1n };
        committed.record(head.number, head.hash);
      }

      const settings = deps.settings;
      const follower = createRangeFollower({
        reads,
        ring,
        topics,
        maxSpan,
        ringSize: deps.ringSize,
        settings: settings.follow,
      });
      const queue = createAuditQueue(settings.audit().queueCapacity);
      queue.push({ from: Math.max(1, Number(cp.block) - forkBound), to: Number(cp.block), mode: 'recheck' });
      // What a run left owed (a swap held inside the reorg window, or a range the other operator could not be read for)
      // is read again from its first block, however far the chain has moved since.
      const owed = await openOwed(db, chainNo);
      if (owed.block !== null && owed.block <= Number(cp.block))
        queue.restore({ from: Math.max(1, owed.block), to: Number(cp.block), mode: 'recheck' });
      let directory: PoolDirectory = new Map();
      let directoryAt = clock.now();
      /** Pools whose candles are owed: their swaps were stored while a token's decimals were unknown. */
      const owing = new Set<string>();
      const readDirectory = async () => {
        directory = await loadDirectory(db, chainNo);
        directoryAt = clock.now();
        for (const record of directory.values()) if (decimalsOf(record) === undefined) owing.add(record.poolId);
      };
      await readDirectory();
      // A fold left unfinished by an earlier process: the decimals were filled before this one started.
      for (const poolId of await owedPools(
        db,
        [...directory.values()].filter((record) => decimalsOf(record) !== undefined).map((record) => record.poolId),
      ))
        owing.add(poolId);
      const deployments = await loadDeployments(db, chainNo);
      /** The state of every pool of the directory, kept between batches: the handlers change these drafts in place. */
      const memory = await loadDrafts(db, directory);
      // A publish or a rollback cleanup that failed after the commit is not repeated by following: do it again here.
      await reconcileLive({
        db,
        port: live,
        env,
        chainNo,
        directory,
        tip: cp.block,
        window: forkBound,
        bounds: deps.settings.swapStream(),
        concurrency: deps.settings.publishConcurrency(),
      });
      feed({ type: 'loaded' });

      const refreshDirectory = async () => {
        await readDirectory();
        for (const [pool, draft] of await loadDrafts(
          db,
          directory,
          [...directory.keys()].filter((pool) => !memory.has(pool)),
        ))
          memory.set(pool, draft);
      };
      /**
       * A pool whose tokens had no decimals has its swaps stored and no candles. Once the directory shows the decimals,
       * its candles are folded from those swaps, so no swap is lost to the wait.
       */
      const settleDecimals = async () => {
        if (owing.size === 0) return;
        const waits = [...directory.values()].some(
          (record) => owing.has(record.poolId) && decimalsOf(record) === undefined,
        );
        if (waits && clock.now() - directoryAt >= settings.directoryRefreshMs()) await refreshDirectory();
        const present = new Set<string>();
        let pools = 0;
        let swaps = 0;
        for (const record of directory.values()) {
          present.add(record.poolId);
          const decimals = decimalsOf(record);
          if (!owing.has(record.poolId) || decimals === undefined) continue;
          swaps += await refoldCandles(db, record.poolId, decimals);
          owing.delete(record.poolId);
          pools++;
        }
        // A pool a reorg deleted owes nothing.
        for (const poolId of owing) if (!present.has(poolId)) owing.delete(poolId);
        if (pools > 0) report({ type: 'refold', pools, swaps });
      };
      /** Registers the pools a batch's creation events announced and reads the directory again; returns the refusals. */
      const register = async (created: BatchOutput['registered']) => {
        if (created.length === 0) return 0;
        const { refused } = await registerCreated(db, module.id, chainNo, deployments, created);
        await readDirectory();
        return refused.length;
      };
      const batchContext = (drafts: ReadonlyMap<string, PoolDraft>, logs: readonly RawLog[]) => {
        const loaded = new Map(drafts);
        for (const log of logs)
          for (const pool of poolKeysOf(log)) if (!loaded.has(pool)) loaded.set(pool, emptyDraft());
        return createBatchContext(module.id, loaded);
      };

      const rollBackTo = async (block: CommittedBlock) => {
        const depth = Number(cp.block) - block.height;
        const pools = await rollback({
          db,
          chainNo,
          expect: cp.revision,
          to: { block: BigInt(block.height), hash: hex(block.hash) },
          directory,
        });
        // The stored state is back at the fork point: drop the live fields of the pools it changed so the next event
        // writes them again under their revision, and the headers read after the fork.
        const byId = new Map([...directory.values()].map((record) => [record.poolId, record]));
        for (const pool of pools) {
          if (!byId.has(pool)) continue;
          await live.command(['DEL', poolKey(env, pool), ...CANDLE_INTERVALS.map((i) => candleKey(env, pool, i))]);
          await rollbackSwaps(live, env, pool, block.height, settings.swapStream());
        }
        await readDirectory();
        for (const pool of memory.keys()) if (!directory.has(pool)) memory.delete(pool);
        const changed = [...directory].filter(([, record]) => pools.includes(record.poolId)).map(([pool]) => pool);
        for (const [pool, draft] of await loadDrafts(db, directory, changed)) memory.set(pool, draft);
        committed.truncate(block.height);
        ring.forgetFrom(block.height + 1);
        cp = { block: BigInt(block.height), hash: hex(block.hash), revision: cp.revision + 1n };
        report({ type: 'reorg', depth, to: block.height, pools: pools.length });
      };

      const timeMsOf = (block: number) => {
        const header = ring.get(block);
        if (header === undefined) throw new Error(`the header of block ${block} is not known`);
        return header.timestamp * 1000;
      };

      let auditRetryAt = 0;
      let preferRecheck = false;
      /**
       * Ranges that held a swap the other operator lacks but that was still inside the reorg window, each with the
       * block the chain must reach before it can be removed. They go back to the re-check then, not before, so a range
       * inside the window is not read again on every step. Bounded by the queue's capacity: past it the two oldest
       * become one range covering both.
       */
      const held: { range: AuditRange; readyAt: number }[] = [];
      const hold = (range: AuditRange, readyAt: number) => {
        held.push({ range, readyAt });
        if (held.length > settings.audit().queueCapacity) {
          const [a, b] = held.splice(0, 2) as [(typeof held)[number], (typeof held)[number]];
          held.unshift({
            range: {
              from: Math.min(a.range.from, b.range.from),
              to: Math.max(a.range.to, b.range.to),
              mode: a.range.mode,
            },
            readyAt: Math.max(a.readyAt, b.readyAt),
          });
        }
      };
      const auditStep = async () => {
        if (deps.audit === undefined) return;
        await auditOnce();
        // Saved after a step that ended, never from a failed one: a range a failed step had taken is then still owed.
        const oldest = Math.min(...held.map((entry) => entry.range.from), queue.oldest() ?? Infinity);
        await owed.save(Number.isFinite(oldest) ? oldest : null);
      };
      const auditOnce = async () => {
        if (deps.audit === undefined) return;
        if (clock.now() < auditRetryAt) return;
        for (let i = held.length - 1; i >= 0; i--) {
          const entry = held[i] as (typeof held)[number];
          if (Number(cp.block) < entry.readyAt) continue;
          queue.restore(entry.range);
          held.splice(i, 1);
        }
        const { span, receiptConcurrency, retryMs } = settings.audit();
        // Alternate while both queues have work, so sustained catch-up cannot starve restored ranges.
        const takeWaiting = () => queue.take({ auditorHead: ring.head() ?? 0, lag: module.audit.lag, span });
        const range = preferRecheck
          ? (queue.takeRecheck(span) ?? takeWaiting())
          : (takeWaiting() ?? queue.takeRecheck(span));
        if (range === null) return;
        preferRecheck = !preferRecheck;
        const to = Math.min(range.to, Number(cp.block));
        if (range.from > to) return;
        const byId = new Map([...directory.values()].map((record) => [record.poolId, record]));
        const refs = new Set([...directory.keys()].map((pool) => pool.split(':').pop()?.slice(2) ?? ''));
        /** The height of each stored event the audit read, to tell which removals are past the reorg window. */
        const heights = new Map<string, number>();
        let found: Awaited<ReturnType<typeof auditRange>>;
        let repairTimesOf: ReadonlyMap<number, number> = new Map();
        try {
          found = await auditRange({
            ...deps.audit,
            from: range.from,
            to,
            span,
            receiptConcurrency,
            refs,
            stored: async (start, end) =>
              (
                await db
                  .selectFrom('market.swaps')
                  .select(['block_hash', 'block_number', 'event_index', 'tx_hash', 'pool_id'])
                  .where('chain_no', '=', chainNo)
                  .where('block_number', '>=', String(start))
                  .where('block_number', '<=', String(end))
                  .execute()
              )
                .filter((swap) => byId.has(String(swap.pool_id)))
                .map((swap) => {
                  const blockHash = `0x${swap.block_hash.toString('hex')}`;
                  heights.set(identityOf(blockHash, swap.event_index), Number(swap.block_number));
                  return { blockHash, logIndex: swap.event_index, txHash: `0x${swap.tx_hash.toString('hex')}` };
                }),
          });
          if (found.repair.length > 0)
            repairTimesOf = await repairTimes({
              logs: found.repair,
              range: { from: range.from, to },
              checkpoint: { number: Number(cp.block), hash: `0x${cp.hash?.toString('hex')}` },
              header: reads.header,
              concurrency: settings.audit().headerConcurrency,
            });
        } catch {
          // The audit is optional and runs after the commit: a failed read of the other operator must not stop the
          // chain. The range goes back to be read again once the wait is over.
          queue.restore(range);
          auditRetryAt = clock.now() + retryMs;
          report({ type: 'audit-failed', from: range.from, to, retryInMs: retryMs });
          return;
        }
        // A removal is final: only a range past the reorg window is trusted to be canonical, so the chain cannot
        // still reorganise to the swaps the other operator lacks. A nearer one is reported and left.
        const removable = found.remove.filter(
          (event) =>
            (heights.get(identityOf(event.blockHash, event.logIndex)) ?? Infinity) <= Number(cp.block) - forkBound,
        );
        const kept = found.remove.filter((event) => !removable.includes(event));
        if (kept.length > 0) {
          const newest = Math.max(
            ...kept.map((event) => heights.get(identityOf(event.blockHash, event.logIndex)) ?? 0),
          );
          hold({ ...range, to }, newest + forkBound);
        }
        report({
          type: 'audit',
          from: range.from,
          to,
          repaired: found.repair.length,
          removed: removable.length,
          held: found.remove.length - removable.length,
          unsettled: found.unsettled,
        });
        if (found.repair.length > 0) await repair(found.repair, repairTimesOf);
        if (removable.length > 0) await remove(removable, range.from, to);
      };

      /**
       * Deletes stored swaps the chain does not hold and refolds what they fed. The pools' live keys are dropped so
       * the next event writes them again, and their drafts are read again from the store.
       */
      const remove = async (events: readonly StoredEvent[], from: number, to: number) => {
        const pools = await removeSwaps({
          db,
          chainNo,
          checkpoint: { revision: cp.revision, block: cp.block, hash: cp.hash as Buffer | null },
          range: { from: BigInt(from), to: BigInt(to) },
          events,
          directory,
          depthKeptFrom: cp.block > BigInt(forkBound) ? cp.block - BigInt(forkBound) : 0n,
        });
        cp = { ...cp, revision: cp.revision + 1n };
        const changed = [...directory].filter(([, record]) => pools.includes(record.poolId));
        for (const [, record] of changed)
          await live.command([
            'DEL',
            poolKey(env, record.poolId),
            ...CANDLE_INTERVALS.map((i) => candleKey(env, record.poolId, i)),
          ]);
        for (const [pool, draft] of await loadDrafts(
          db,
          directory,
          changed.map(([pool]) => pool),
        ))
          memory.set(pool, draft);
      };

      /**
       * Stores swaps the flush missed. The logs go through the handlers on copies of the drafts, so the pools' newer
       * state is never moved back, and through the flush at the current tip: the pool state keeps its higher revision and
       * the candles are folded again from the stored swaps.
       */
      const repair = async (logs: readonly RawLog[], times: ReadonlyMap<number, number>) => {
        const copies = new Map([...memory].map(([pool, draft]) => [pool, { ...draft, extra: { ...draft.extra } }]));
        const context = batchContext(copies, logs);
        await indexBatch({
          ...(deps.read && { read: deps.read }),
          pairs,
          snapshot,
          sources,
          batch: context,
          logs,
          timeMsOf: (block) => {
            const time = times.get(block);
            if (time === undefined) throw new Error(`repair header ${block} is not verified`);
            return time;
          },
        });
        await register(context.output().registered);
        const { output } = scoped(context.output(), directory);
        await flush({
          db,
          chainNo,
          expect: cp.revision,
          tip: { block: cp.block, hash: cp.hash as Buffer },
          output,
          directory,
          forkBound,
        });
        cp = { ...cp, revision: cp.revision + 1n };
      };

      while (!owned.aborted) {
        await settleDecimals();
        let batch: Awaited<ReturnType<typeof follower.next>>;
        try {
          batch = await follower.next(Number(cp.block));
        } catch (error) {
          // A header or log answer that no longer matches the ring: the chain moved under it. Read it again.
          ring.forgetFrom(Number(cp.block) + 1);
          throw error;
        }
        if (batch === null) {
          feed({ type: 'lag', blocks: 0 });
          await auditStep();
          await clock.sleep(coalesceMs, owned);
          continue;
        }
        if (cp.hash !== null && batch.first.parentHash.toLowerCase() !== `0x${cp.hash.toString('hex')}`) {
          const found = await findFork(committed.newestFirst(), hashesAt);
          if (found.kind === 'too-deep') {
            feed({ type: 'forkTooDeep' });
            throw new Error(`no committed block within ${forkBound} blocks of ${cp.block} is canonical`);
          }
          await rollBackTo(found.block);
          continue;
        }

        const started = clock.now();
        const context = batchContext(memory, batch.logs);
        const quarantined = await indexBatch({
          ...(deps.read && { read: deps.read }),
          pairs,
          snapshot,
          sources,
          batch: context,
          logs: batch.logs,
          timeMsOf,
        });

        const refused = await register(context.output().registered);
        const settled = scoped(context.output(), directory);
        if (settled.skipped > 0 && clock.now() - directoryAt >= settings.directoryRefreshMs()) {
          await refreshDirectory();
        }
        const tip = { block: BigInt(batch.tip.number), hash: hex(batch.tip.hash) };
        if (deps.audit !== undefined) {
          // Persist before advancing the follow checkpoint: even a failed repair/removal must leave the whole
          // waiting suffix discoverable after restart, including this batch if its commit or publication fails.
          await owed.save(
            Math.min(batch.range.from, queue.oldest() ?? Infinity, ...held.map((entry) => entry.range.from)),
          );
        }
        const flushed = await flush({
          db,
          chainNo,
          expect: cp.revision,
          tip,
          output: settled.output,
          directory,
          forkBound,
        });
        for (const swap of settled.output.swaps) committed.record(swap.event.block, swap.event.blockHash);
        committed.record(batch.tip.number, batch.tip.hash);
        // A pool created in this batch continues from the state the batch gave it.
        for (const { pool } of context.output().registered) {
          const draft = settled.output.touched.get(pool)?.draft;
          if (draft !== undefined) memory.set(pool, draft);
        }
        cp = { block: tip.block, hash: tip.hash, revision: cp.revision + 1n };

        await publishWarm(live, env, directory, settled.output.touched, settings.publishConcurrency());
        await publishSwapsAndCandles(
          live,
          env,
          directory,
          settled.output,
          flushed.candles,
          settings.swapStream(),
          settings.publishConcurrency(),
        );
        const moved = queue.push({ from: batch.range.from, to: batch.range.to, mode: 'range' });
        if (moved !== undefined) report({ type: 'audit-moved', range: moved, moved: queue.moved() });
        await auditStep();

        const head = ring.head() ?? batch.tip.number;
        const lagBlocks = Math.max(0, head - batch.tip.number);
        feed({ type: 'lag', blocks: lagBlocks });
        report({
          type: 'batch',
          from: batch.range.from,
          to: batch.range.to,
          swaps: settled.output.swaps.length,
          skipped: settled.skipped,
          quarantined: quarantined.length,
          refused,
          lagBlocks,
          flushMs: clock.now() - started,
        });
        report({
          type: 'structures',
          sizes: [
            { name: 'committed', size: committed.newestFirst().length, capacity: forkBound + 1 },
            { name: 'auditQueue', size: queue.size(), capacity: settings.audit().queueCapacity },
            { name: 'recheck', size: queue.recheckSize(), capacity: settings.audit().queueCapacity },
            { name: 'rejected', size: deps.rejected.size(), capacity: deps.rejected.capacity },
          ],
        });
        if (isReady(state)) await clock.sleep(coalesceMs, owned);
      }
    });
    if (outcome === 'lost') throw new Error('the chain lease was lost');
  };
}
