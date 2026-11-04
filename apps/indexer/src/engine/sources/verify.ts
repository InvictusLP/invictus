import type { Rejected } from './rejected.ts';
import type { Snapshot, SourceEntry } from './snapshot.ts';

/** What a verifier found of one address; `failed` is a call that did not answer, which proves nothing. */
export type Verdict = 'ours' | 'foreign' | 'failed';

/** Asks the chain about addresses in one round, and answers in the order asked. It throws when the chain is down. */
type Verifier = (addresses: readonly string[]) => Promise<readonly Verdict[]>;

/** A pool source an unknown emitter may turn out to be. */
export type Candidate = Readonly<{ entry: SourceEntry; verify: Verifier }>;

export type SourcesOptions = Readonly<{
  snapshot: Snapshot;
  rejected: Rejected;
  candidates: readonly Candidate[];
  /** Addresses per verifier call (one Multicall). */
  batch: number;
  /** Verifier calls in flight at once, across every `resolve`. */
  concurrency: number;
  /** Calls allowed to wait for a slot; a call past it is refused, so the queue is bounded. */
  queue: number;
  now: () => number;
}>;

export type Sources = Readonly<{
  /**
   * Decides each address: ours (now in the snapshot), foreign (now rejected) or failed (nothing cached, ask again at
   * its next log). Concurrent calls ask the chain once per address. Throws when a verifier does, or when the queue of
   * verifier calls is full, with nothing cached.
   */
  resolve(addresses: readonly string[]): Promise<ReadonlyMap<string, Verdict>>;
}>;

export function createSources(options: SourcesOptions): Sources {
  const { snapshot, rejected, candidates, batch, concurrency, queue, now } = options;
  if (!Number.isSafeInteger(batch) || batch < 1) throw new RangeError('batch must be a positive integer');
  if (!Number.isSafeInteger(concurrency) || concurrency < 1) throw new RangeError('concurrency must be positive');
  if (!Number.isSafeInteger(queue) || queue < 0) throw new RangeError('queue must not be negative');
  let active = 0;
  const waiting: Array<() => void> = [];

  /** Runs `work` once a slot is free; a free slot is handed to the next waiter, so `active` never exceeds the bound. */
  async function inSlot<T>(work: () => Promise<T>): Promise<T> {
    if (active < concurrency) active++;
    else {
      if (waiting.length >= queue) throw new Error('verification queue is full');
      await new Promise<void>((resolve) => waiting.push(resolve));
    }
    try {
      return await work();
    } finally {
      const next = waiting.shift();
      if (next) next();
      else active--;
    }
  }
  const inflight = new Map<string, Promise<Verdict>>();

  async function verifyChunk(chunk: readonly string[]): Promise<ReadonlyMap<string, Verdict>> {
    const outcomes = new Map<string, Verdict>();
    const failed = new Set<string>();
    let open = chunk;
    for (const candidate of candidates) {
      if (open.length === 0) break;
      const verdicts = await candidate.verify(open);
      if (verdicts.length !== open.length) throw new Error('verifier answered a different number of addresses');
      const next: string[] = [];
      open.forEach((address, i) => {
        const verdict = verdicts[i];
        if (verdict === 'ours') {
          snapshot.add(address, candidate.entry);
          outcomes.set(address, 'ours');
          return;
        }
        if (verdict === 'failed') failed.add(address);
        next.push(address);
      });
      open = next;
    }
    for (const address of open) {
      if (failed.has(address)) outcomes.set(address, 'failed');
      else {
        rejected.add(address, now());
        outcomes.set(address, 'foreign');
      }
    }
    return outcomes;
  }

  return {
    async resolve(addresses) {
      const result = new Map<string, Verdict>();
      const waits: Promise<void>[] = [];
      const fresh: string[] = [];
      for (const address of new Set(addresses)) {
        if (snapshot.get(address) !== undefined) result.set(address, 'ours');
        else if (rejected.has(address, now())) result.set(address, 'foreign');
        else {
          const pending = inflight.get(address);
          if (pending) waits.push(pending.then((outcome) => void result.set(address, outcome)));
          else fresh.push(address);
        }
      }
      for (let i = 0; i < fresh.length; i += batch) {
        const chunk = fresh.slice(i, i + batch);
        const run = inSlot(() => verifyChunk(chunk));
        for (const address of chunk) {
          const own = run.then((outcomes) => outcomes.get(address) as Verdict).finally(() => inflight.delete(address));
          inflight.set(address, own);
          waits.push(own.then((outcome) => void result.set(address, outcome)));
        }
      }
      await Promise.all(waits);
      return result;
    },
  };
}
