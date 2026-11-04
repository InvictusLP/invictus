import { alignDown } from './windows.ts';

const MINUTE = 60;

/**
 * A hashed timing wheel of one-minute slots. An entry is due at an absolute minute-aligned time and is keyed, so a
 * second schedule of a key adds to the entry instead of making another. A slot keeps entries whose time has not
 * come (the wheel wraps), so no round count is needed. Scheduling and expiring are O(1).
 */
export class TimingWheel<T> {
  readonly #slots: Map<string, { at: number; value: T }>[];
  readonly slotCount: number;
  #clock: number;
  #size = 0;

  /** `start` is the time (seconds) the wheel is at: entries before it are never due. */
  constructor(start: number, slotCount = 2880) {
    this.slotCount = slotCount;
    this.#slots = Array.from({ length: slotCount }, () => new Map());
    this.#clock = alignDown(start, MINUTE);
  }

  get clock(): number {
    return this.#clock;
  }

  schedule(key: string, at: number, value: T, merge: (held: T, added: T) => T): void {
    if (at % MINUTE !== 0 || at <= this.#clock) throw new RangeError('an entry is due on a future minute');
    const slot = this.#slots[(at / MINUTE) % this.slotCount] as Map<string, { at: number; value: T }>;
    const held = slot.get(key);
    if (held && held.at !== at) throw new RangeError('a key is scheduled for one time at once');
    if (!held) this.#size += 1;
    slot.set(key, { at, value: held ? merge(held.value, value) : value });
  }

  /**
   * Moves the wheel to `now`, one minute at a time and in order, and hands each due entry to `due` (which may
   * schedule more). Any gap is exact: an entry not yet due is skipped, and once the wheel is empty the clock jumps to
   * `now`, so a long gap costs O(entries + minutes until the last one is due).
   */
  advance(now: number, due: (key: string, at: number, value: T) => void): void {
    const target = alignDown(now, MINUTE);
    if (target < this.#clock) throw new RangeError('time went backwards');
    while (this.#clock < target) {
      if (this.#size === 0) {
        this.#clock = target;
        break;
      }
      this.#clock += MINUTE;
      const slot = this.#slots[(this.#clock / MINUTE) % this.slotCount] as Map<string, { at: number; value: T }>;
      for (const [key, entry] of [...slot]) {
        if (entry.at > this.#clock) continue;
        slot.delete(key);
        this.#size -= 1;
        due(key, entry.at, entry.value);
      }
    }
  }

  get size(): number {
    return this.#size;
  }
}
