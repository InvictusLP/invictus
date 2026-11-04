import { createChainId } from '@invictus/core';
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
import { CasError, createStorage } from './storage.ts';

const CHAIN = createChainId('eip155:4663');
const FORK_BOUND = 4;
const MAX_SPAN = 20;
const LEASE_MS = defaultRuntimeSettings.leaseTtlMs;
const PAUSE_MS = LEASE_MS + 1000;
const STEP_MS = 100;

export type SimOptions = Readonly<{
  steps: number;
  runners: number;
  crashRate: number;
  lieRate: number;
  reorgRate: number;
  /** The chance a runner freezes mid-batch for longer than its lease lives. */
  pauseRate: number;
}>;
export const defaultSim: SimOptions = {
  steps: 300,
  runners: 2,
  crashRate: 0.02,
  lieRate: 0.1,
  reorgRate: 0.05,
  pauseRate: 0,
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

  const frozenUntil = new Map<string, number>();
  const leasePort = (holder: string): LeasePort => ({
    acquire: async () => storage.acquire(holder, clock.now(), LEASE_MS),
    renew: async () => {
      // A paused process renews nothing; its renewal runs when the pause ends.
      const until = frozenUntil.get(holder) ?? 0;
      if (until > clock.now()) await clock.sleep(until - clock.now(), new AbortController().signal);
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
          storage.takeover();
          log('takeover', { holder });
          while (!owned.aborted) {
            await clock.sleep(STEP_MS, owned);
            if (owned.aborted) return;
            if (rng.next() < crashRate) throw new Error('simulated crash');
            const cp = storage.checkpoint();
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
              await clock.sleep(PAUSE_MS, new AbortController().signal);
            }
            try {
              storage.flush(holder, clock.now(), cp, blocks, answer);
              log('flush', { holder, to: storage.checkpoint().height, answer });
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
    await clock.advance(STEP_MS);
  }
  // Settle: no more lies or crashes, and wait out a lease a crashed runner may still hold.
  provider.setLieRate(0);
  crashRate = 0;
  pauseRate = 0;
  for (let i = 0; i < 400 && storage.checkpoint().height !== chain.head().height; i++)
    await clock.advance(STEP_MS * 10);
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
