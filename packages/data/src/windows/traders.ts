import { alignDown, WINDOW_IDS, WINDOWS, type WindowId } from './windows.ts';

type Node = { trader: string; last: number; before: Node | null; after: Node | null };
export type TraderCounts = Readonly<{ cur: number; prev: number }>;

const LONGEST = Math.max(...WINDOW_IDS.map((id) => WINDOWS[id].length));

/**
 * The exact number of distinct traders of one pool over each window (t − W, t] and over the window before. A
 * distinct count cannot be subtracted, so traders sit in a list ordered by their last swap and a cursor per window
 * marks the oldest trader still inside it. O(windows) per swap, O(1) amortised per expiry; memory O(traders of the
 * last day) and a counter ring per window. Calls are in non-decreasing time.
 */
export class DistinctTraders {
  readonly #nodes = new Map<string, Node>();
  #head: Node | null = null;
  #tail: Node | null = null;
  #now: number;
  readonly #cursor = new Map<WindowId, Node | null>();
  readonly #count = new Map<WindowId, number>();
  /** Count at each bucket boundary, one slot more than the window holds so the boundary W back is still there. */
  readonly #ring = new Map<WindowId, Uint32Array>();
  /** The last boundary recorded per window. */
  readonly #recorded = new Map<WindowId, number>();

  /** `start` is the time (seconds) the counting begins at. */
  constructor(start: number) {
    this.#now = start;
    for (const id of WINDOW_IDS) {
      const { length, bucket } = WINDOWS[id];
      this.#cursor.set(id, null);
      this.#count.set(id, 0);
      this.#ring.set(id, new Uint32Array(length / bucket + 1));
      // The last boundary before `start`: a boundary at `start` itself is still to be recorded after its swaps.
      this.#recorded.set(id, Math.ceil(start / bucket) * bucket - bucket);
    }
  }

  #expire(id: WindowId, to: number) {
    let cursor = this.#cursor.get(id) ?? null;
    let count = this.#count.get(id) as number;
    const from = to - WINDOWS[id].length;
    while (cursor && cursor.last <= from) {
      cursor = cursor.after;
      count -= 1;
    }
    this.#cursor.set(id, cursor);
    this.#count.set(id, count);
  }

  #advance(now: number) {
    if (now < this.#now) throw new RangeError('time went backwards');
    for (const id of WINDOW_IDS) {
      const { bucket } = WINDOWS[id];
      const ring = this.#ring.get(id) as Uint32Array;
      // Record the boundaries passed since the last call; older than one ring's worth are overwritten anyway.
      const last = alignDown(now - 1, bucket);
      let boundary = Math.max((this.#recorded.get(id) as number) + bucket, last - (ring.length - 1) * bucket);
      for (; boundary <= last; boundary += bucket) {
        this.#expire(id, boundary);
        ring[(boundary / bucket) % ring.length] = this.#count.get(id) as number;
      }
      this.#recorded.set(id, Math.max(this.#recorded.get(id) as number, last));
      this.#expire(id, now);
    }
    this.#now = now;
    while (this.#head && this.#head.last <= now - LONGEST) {
      this.#nodes.delete(this.#head.trader);
      this.#head = this.#head.after;
      if (this.#head) this.#head.before = null;
      else this.#tail = null;
    }
  }

  see(trader: string, time: number): void {
    this.#advance(time);
    const node = this.#nodes.get(trader);
    for (const id of WINDOW_IDS)
      if (!node || node.last <= time - WINDOWS[id].length) this.#count.set(id, (this.#count.get(id) as number) + 1);
    let moved = node;
    if (node) {
      for (const id of WINDOW_IDS) if (this.#cursor.get(id) === node) this.#cursor.set(id, node.after);
      if (node.before) node.before.after = node.after;
      else this.#head = node.after;
      if (node.after) node.after.before = node.before;
      else this.#tail = node.before;
      node.last = time;
      node.before = this.#tail;
      node.after = null;
    } else {
      moved = { trader, last: time, before: this.#tail, after: null };
      this.#nodes.set(trader, moved);
    }
    const placed = moved as Node;
    if (this.#tail) this.#tail.after = placed;
    else this.#head = placed;
    this.#tail = placed;
    for (const id of WINDOW_IDS) if (!this.#cursor.get(id)) this.#cursor.set(id, placed);
  }

  /** The counts at `now`, exact to the second. */
  read(now: number): Record<WindowId, TraderCounts> {
    this.#advance(now);
    const out = {} as Record<WindowId, TraderCounts>;
    for (const id of WINDOW_IDS) {
      const { length, bucket } = WINDOWS[id];
      const ring = this.#ring.get(id) as Uint32Array;
      const boundary = alignDown(now, bucket) - length;
      const slot = boundary / bucket;
      // A boundary before time zero has no record: nothing was counted then.
      const prev = slot < 0 ? 0 : (ring[slot % ring.length] as number);
      out[id] = { cur: this.#count.get(id) as number, prev };
    }
    return out;
  }
}
