import { TimingWheel } from './wheel.ts';
import { alignDown, WINDOW_IDS, WINDOWS, type WindowId } from './windows.ts';

/** Sums per bucket as scaled integers, in an order the caller fixes (trades, volume, …); never floats. */
export type Sums = readonly bigint[];
export type WindowSums = Readonly<{ cur: Sums; prev: Sums }>;

type Expiry = Readonly<{ pool: string; window: WindowId; bucket: number; delta: Sums; kind: 'toPrev' | 'out' }>;

const plus = (a: Sums, b: Sums): Sums => a.map((x, i) => x + (b[i] as bigint));
const minus = (a: Sums, b: Sums): Sums => a.map((x, i) => x - (b[i] as bigint));
const sameKind = (held: Expiry, added: Expiry): Expiry => {
  if (held.kind !== added.kind) throw new Error('a bucket cannot be in two places');
  return { ...held, delta: plus(held.delta, added.delta) };
};

/**
 * Per pool and window, the sums over the last W and over the W before it, kept on time without events: a bucket
 * leaves W at b + W and the window before at b + 2W, and a timing wheel fires both. O(1) per bucket and window.
 * Time comes in as a parameter on every call; calls are in non-decreasing time.
 */
export class Rollup {
  readonly #wheel: TimingWheel<Expiry>;
  readonly #sums = new Map<string, Map<WindowId, { cur: Sums; prev: Sums }>>();
  readonly #zero: Sums;
  readonly width: number;

  /** `width` is the number of sums in a bucket; `start` the time (seconds) the rollup begins at. */
  constructor(width: number, start: number) {
    this.width = width;
    this.#zero = Array.from({ length: width }, () => 0n);
    this.#wheel = new TimingWheel(start);
  }

  #of(pool: string, window: WindowId) {
    const windows = this.#sums.get(pool) ?? new Map<WindowId, { cur: Sums; prev: Sums }>();
    this.#sums.set(pool, windows);
    const sums = windows.get(window) ?? { cur: this.#zero, prev: this.#zero };
    windows.set(window, sums);
    return sums;
  }

  /** Expires what is due at `now` and returns the pools whose sums changed. */
  tick(now: number): Set<string> {
    const touched = new Set<string>();
    this.#wheel.advance(now, (_key, _at, e) => {
      const sums = this.#of(e.pool, e.window);
      touched.add(e.pool);
      if (e.kind === 'toPrev') {
        sums.cur = minus(sums.cur, e.delta);
        sums.prev = plus(sums.prev, e.delta);
        this.#schedule({ ...e, kind: 'out' }, e.bucket + 2 * WINDOWS[e.window].length);
      } else sums.prev = minus(sums.prev, e.delta);
    });
    return touched;
  }

  #schedule(entry: Expiry, at: number) {
    this.#wheel.schedule(`${entry.pool}|${entry.window}|${entry.bucket}`, at, entry, sameKind);
  }

  /**
   * Adds `delta` of the swaps at `time` (any second of the minute) to every window it belongs to. Expiry up to `now`
   * runs first, so the add sees the same windows a direct sum would. Returns the pools changed, this one included
   * when any window took the delta.
   */
  add(pool: string, time: number, delta: Sums, now: number): Set<string> {
    if (delta.length !== this.width) throw new RangeError('a delta has the width of the rollup');
    if (time > now) throw new RangeError('a bucket is not in the future');
    const touched = this.tick(now);
    for (const id of WINDOW_IDS) {
      const { length, bucket: size } = WINDOWS[id];
      const n = alignDown(now, size);
      const b = alignDown(time, size);
      const sums = this.#of(pool, id);
      if (b > n - length) {
        sums.cur = plus(sums.cur, delta);
        this.#schedule({ pool, window: id, bucket: b, delta, kind: 'toPrev' }, b + length);
      } else if (b > n - 2 * length) {
        sums.prev = plus(sums.prev, delta);
        this.#schedule({ pool, window: id, bucket: b, delta, kind: 'out' }, b + 2 * length);
      } else continue;
      touched.add(pool);
    }
    return touched;
  }

  read(pool: string, window: WindowId): WindowSums {
    return this.#sums.get(pool)?.get(window) ?? { cur: this.#zero, prev: this.#zero };
  }
}
