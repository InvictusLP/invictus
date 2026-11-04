import { createChainId } from '@invictus/core';
import { type AuditRange, createAuditQueue } from '../../src/engine/audit/queue.ts';
import { auditRange } from '../../src/engine/audit/range.ts';
import { findFork } from '../../src/engine/reorg/fork.ts';
import { type LeasePort, withLease } from '../../src/engine/runtime/lease.ts';
import { defaultRuntimeSettings } from '../../src/engine/runtime/settings.ts';
import { type ChainState, initialState, next } from '../../src/engine/runtime/state.ts';
import { type Runner, supervise } from '../../src/engine/runtime/supervisor.ts';
import {
  checkpointNeverMovesBack,
  nothingFromInvalidAnswers,
  oneWriterAtATime,
  rowsEqualCanonical,
} from '../invariants.ts';
import { createChain } from './chain.ts';
import { createClock } from './clock.ts';
import { createProvider } from './provider.ts';
import { createRng } from './rng.ts';
import { CasError, type Checkpoint, createStorage } from './storage.ts';

const CHAIN = createChainId('eip155:4663');
const FORK_BOUND = 4;
const MAX_SPAN = 20;
const LEASE_MS = defaultRuntimeSettings.leaseTtlMs;
const PAUSE_MS = LEASE_MS + 1000;
const AUDIT_LAG = 3;
const AUDIT_SPAN = 20;
/** Small, so a runner that falls behind overflows into the re-check. */
const AUDIT_CAPACITY = 8;
const LATE_POOL = 'pool-c';
const POOLS = ['pool-a', 'pool-b', LATE_POOL];
const STEP_MS = 100;

export type SimOptions = Readonly<{
  steps: number;
  runners: number;
  crashRate: number;
  lieRate: number;
  reorgRate: number;
  /** The chance a runner freezes mid-batch for longer than its lease lives. */
  pauseRate: number;
  /** One pool is learnt late: its events before that are skipped, and only the audit can bring them back. */
  lateSource: boolean;
  /** Whether the audit runs; off only to show that a late source needs it. */
  audit: boolean;
}>;
export const defaultSim: SimOptions = {
  steps: 300,
  runners: 2,
  crashRate: 0.02,
  lieRate: 0.1,
  reorgRate: 0.05,
  pauseRate: 0,
  lateSource: false,
  audit: true,
};

/** Runs the chain, its providers and storage for `options.steps` virtual steps, then lets the runners settle. */
export async function simulate(seed: number, options: SimOptions = defaultSim) {
  const rng = createRng(seed);
  const clock = createClock(rng);
  const chain = createChain(rng);
  const provider = createProvider(chain, rng, { lieRate: options.lieRate });
  const storage = createStorage();
  const trace: string[] = [];
  const log = (event: string, detail: Record<string, unknown> = {}) =>
    trace.push(JSON.stringify({ t: clock.now(), event, ...detail }, (_k, v) => (typeof v === 'bigint' ? `${v}n` : v)));
  let crashRate = options.crashRate;
  let pauseRate = options.pauseRate;
  const known = new Set(options.lateSource ? POOLS.filter((pool) => pool !== LATE_POOL) : POOLS);
  /** Runners that must re-read all they flushed because a source became known. */
  const rereadAll = new Set<string>();

  const hex = (n: number) => `0x${n.toString(16)}`;
  /** The honest operator's in-scope logs of a block range, as the auditor reads them. */
  const logsOf = async (from: number, to: number) =>
    chain
      .canonical()
      .filter((block) => block.height >= from && block.height <= to)
      .flatMap((block) =>
        block.logs.map((entry) => ({
          address: `0x${entry.pool}`,
          topics: [],
          data: '0x',
          blockNumber: hex(block.height),
          blockHash: block.hash,
          transactionHash: entry.tx,
          transactionIndex: '0x0',
          logIndex: hex(entry.index),
        })),
      );
  /** A transaction is in the block whose hash it names while that block is canonical, and nowhere otherwise. */
  const receiptBlock = async (tx: string) => {
    const [blockHash = ''] = tx.split('/');
    return chain.canonical().some((block) => block.hash === blockHash) ? blockHash : undefined;
  };
  const storedHash = (height: number): string => {
    const hash = storage.hashes().get(height);
    if (hash === undefined) throw new Error(`a stored row at ${height} has no stored block hash`);
    return hash;
  };
  /**
   * Compares the stored rows of a range with the canonical logs and repairs through the storage. Returns the checkpoint
   * the repair wrote, which the caller's next write must carry; undefined when nothing was written.
   */
  const audit = async (
    holder: string,
    range: AuditRange,
    cause: 'due' | 'recheck',
  ): Promise<Checkpoint | undefined> => {
    const read = storage.checkpoint();
    const to = Math.min(range.to, read.height);
    if (range.from > to) return undefined;
    const report = await auditRange({
      from: range.from,
      to,
      span: AUDIT_SPAN,
      receiptConcurrency: 4,
      refs: known,
      stored: async (start, end) =>
        [...storage.rows().values()]
          .filter((row) => row.height >= start && row.height <= end)
          .map((row) => ({
            blockHash: storedHash(row.height),
            logIndex: Number(row.key.split(':')[1]),
            txHash: row.tx,
          })),
      logs: logsOf,
      receiptBlock,
    });
    if (report.repair.length === 0 && report.remove.length === 0) return undefined;
    const add = report.repair.map((entry) => {
      const height = Number(BigInt(entry.blockNumber));
      const index = Number(BigInt(entry.logIndex));
      const found = chain.block(height)?.logs[index];
      if (found === undefined) throw new Error(`the audit names a log the chain lacks: ${height}:${index}`);
      return {
        key: `${height}:${index}`,
        height,
        pool: found.pool,
        amount: found.amount,
        answer: 0,
        tx: entry.transactionHash,
      };
    });
    const heightOf = (blockHash: string): number => {
      const found = [...storage.hashes()].find(([, hash]) => hash === blockHash);
      if (found === undefined) throw new Error(`the audit removes a row of block ${blockHash}, which is not stored`);
      return found[0];
    };
    let written: Checkpoint;
    try {
      // The repair is a write like a flush: it carries the revision the audit read, so a takeover during the read fails it.
      written = storage.repair(
        holder,
        clock.now(),
        read,
        add,
        report.remove.map((entry) => `${heightOf(entry.blockHash)}:${entry.logIndex}`),
      );
    } catch (error) {
      if (!(error instanceof CasError)) throw error;
      log('cas', { holder, during: 'audit' });
      return undefined;
    }
    log('audit-repair', { holder, cause, from: range.from, to, added: add.length, removed: report.remove.length });
    return written;
  };

  const frozenUntil = new Map<string, number>();
  const leasePort = (holder: string): LeasePort => ({
    acquire: async () => storage.acquire(holder, clock.now(), LEASE_MS),
    renew: async () => {
      // A paused process renews nothing; its renewal runs when the pause ends.
      const until = frozenUntil.get(holder) ?? 0;
      if (until > clock.now()) await clock.sleep(until - clock.now(), stopping.signal);
      return storage.renew(holder, clock.now(), LEASE_MS);
    },
    release: async () => storage.release(holder, clock.now()),
  });
  const committed = () =>
    [...storage.hashes()].map(([height, hash]) => ({ height, hash })).sort((a, b) => b.height - a.height);
  const hashesAt = async (heights: readonly number[]) =>
    new Map(
      heights
        .flatMap((h) => [[h, provider.header(h)?.hash] as const])
        .filter((e): e is [number, string] => e[1] !== undefined),
    );

  const runner =
    (holder: string): Runner =>
    async (_chain, signal) => {
      const outcome = await withLease(
        leasePort(holder),
        clock,
        () => defaultRuntimeSettings,
        signal,
        async (owned) => {
          let state: ChainState = initialState;
          const feed = (signalToReducer: Parameters<typeof next>[1]) => {
            const after = next(state, signalToReducer, MAX_SPAN);
            if (after.kind !== state.kind) log('state', { holder, from: state.kind, to: after.kind });
            state = after;
          };
          feed({ type: 'loaded' });
          const taken = storage.takeover();
          log('takeover', { holder });
          // A new process has not audited what the last one flushed: it re-reads the window a reorg could still touch.
          const queue = createAuditQueue(AUDIT_CAPACITY);
          if (options.audit) {
            queue.push({ from: Math.max(1, taken.height - FORK_BOUND), to: taken.height, mode: 'recheck' });
            // A source learnt before this takeover may not have been audited by the last holder (it can have crashed or lost
            // the lease before it finished): the whole history is read again, which repairs nothing already repaired.
            if (known.has(LATE_POOL) && options.lateSource) queue.push({ from: 1, to: taken.height, mode: 'recheck' });
          }
          while (!owned.aborted) {
            await clock.sleep(STEP_MS, owned);
            if (owned.aborted) return;
            if (rng.next() < crashRate) throw new Error('simulated crash');
            let cp = storage.checkpoint();
            const header = provider.header(cp.height);
            if (header !== undefined && header.hash !== cp.hash) {
              const fork = await findFork(
                committed().filter((block) => block.height >= cp.height - FORK_BOUND),
                hashesAt,
              );
              if (fork.kind === 'too-deep') {
                feed({ type: 'forkTooDeep' });
                return;
              }
              storage.rollback(fork.block.height);
              log('rollback', { holder, to: fork.block.height });
              continue;
            }
            if (options.audit) {
              if (rereadAll.delete(holder)) queue.push({ from: 1, to: cp.height, mode: 'recheck' });
              const due = queue.take({ auditorHead: provider.head(), lag: AUDIT_LAG, span: AUDIT_SPAN });
              if (due !== null) cp = (await audit(holder, due, 'due')) ?? cp;
              else {
                const rest = queue.takeRecheck(AUDIT_SPAN);
                if (rest !== null) cp = (await audit(holder, rest, 'recheck')) ?? cp;
              }
            }
            const head = provider.head();
            feed({ type: 'lag', blocks: head - cp.height });
            if (head === cp.height) continue;
            const { answer, blocks } = provider.blocks(cp.height + 1, Math.min(head, cp.height + MAX_SPAN));
            if (blocks.some((b) => b.hash !== provider.header(b.height)?.hash)) {
              log('rejected', { holder, answer });
              continue;
            }
            if (rng.next() < pauseRate) {
              // The process freezes mid-batch for longer than its lease lives, then flushes what it read before.
              frozenUntil.set(holder, clock.now() + PAUSE_MS);
              log('pause', { holder });
              await clock.sleep(PAUSE_MS, stopping.signal);
            }
            try {
              storage.flush(
                holder,
                clock.now(),
                cp,
                blocks.map((block) => ({ ...block, logs: block.logs.filter((entry) => known.has(entry.pool)) })),
                answer,
              );
              log('flush', { holder, to: storage.checkpoint().height, answer });
              const first = blocks[0] as (typeof blocks)[number];
              const overflow = queue.push({ from: first.height, to: storage.checkpoint().height, mode: 'range' });
              if (overflow !== undefined) log('audit-overflow', { holder, from: overflow.from, to: overflow.to });
            } catch (error) {
              if (!(error instanceof CasError)) throw error;
              log('cas', { holder });
            }
          }
        },
      );
      if (outcome === 'lost') log('lease-lost', { holder });
    };

  const stopping = new AbortController();
  const halted = new Set<string>();
  const supervised = Array.from({ length: options.runners }, (_, i) => {
    const holder = `runner-${i}`;
    return supervise(
      {
        chain: CHAIN,
        run: runner(holder),
        clock,
        settings: () => defaultRuntimeSettings,
        onCrash: (event) => log('crash', { holder, restartInMs: event.restartInMs }),
        onHalt: () => {
          halted.add(holder);
          log('halt', { holder });
        },
      },
      stopping.signal,
    );
  });

  for (let step = 0; step < options.steps; step++) {
    if (rng.next() < 0.8) chain.mine();
    if (rng.next() < options.reorgRate && chain.head().height > FORK_BOUND) chain.reorg(1 + rng.int(2));
    if (options.lateSource && step === Math.floor(options.steps * 0.4)) {
      known.add(LATE_POOL);
      log('source-learnt', { pool: LATE_POOL });
      for (let i = 0; i < options.runners; i++) rereadAll.add(`runner-${i}`);
    }
    await clock.advance(STEP_MS);
  }
  // Settle: no more lies or crashes, and wait out a lease a crashed runner may still hold.
  provider.setLieRate(0);
  crashRate = 0;
  pauseRate = 0;
  for (let i = 0; i < 400 && storage.checkpoint().height !== chain.head().height; i++)
    await clock.advance(STEP_MS * 10);
  // The audit trails the head by its lag and reads a span at a time: give it room to catch up.
  for (let i = 0; i < 60; i++) await clock.advance(STEP_MS * 10);
  stopping.abort();
  await Promise.all(supervised);

  const upTo = storage.checkpoint().height;
  const violations = [
    ...checkpointNeverMovesBack(storage.moves(), FORK_BOUND),
    ...rowsEqualCanonical(storage.rows(), chain.canonical(), upTo),
    ...nothingFromInvalidAnswers(
      storage.flushes().flatMap((f) => f.answers),
      provider.invalid(),
    ),
    ...oneWriterAtATime(storage.grants(), storage.flushes()),
    // Liveness needs a runner: when every runner halted on a crash loop, the chain stays put by design.
    ...(upTo === chain.head().height || halted.size === options.runners
      ? []
      : [`checkpoint ${upTo} did not reach the head ${chain.head().height}`]),
  ];
  return { trace: trace.join('\n'), violations, allHalted: halted.size === options.runners };
}
