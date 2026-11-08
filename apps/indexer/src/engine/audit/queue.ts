/** A block range flushed in one read mode. */
export type AuditRange = Readonly<{ from: number; to: number; mode: string }>;

export type AuditQueue = Readonly<{
  /**
   * Adds a flushed range after the last. When the queue is full the oldest range moves to the re-check instead; it is
   * counted, and returned so the caller can raise the alert.
   */
  push(range: AuditRange): AuditRange | undefined;
  /**
   * The longest prefix of contiguous ranges of one read mode, at most `span` blocks, that the auditor's head is
   * `lag` blocks past; null when the first range is not due. A first range wider than `span` is handed out `span` blocks
   * at a time.
   */
  take(input: { auditorHead: number; lag: number; span: number }): AuditRange | null;
  /** The oldest range waiting in the re-check, at most `span` blocks of it, removed. */
  takeRecheck(span: number): AuditRange | null;
  /** Puts back a range taken for an audit that could not be read: it waits in the re-check, in order of its block. */
  restore(range: AuditRange): void;
  /** The first block of the oldest range waiting in the re-check; undefined when it is empty. */
  oldestRecheck(): number | undefined;
  /** The first block of the oldest range still waiting for the audit; undefined when empty. */
  oldestWaiting(): number | undefined;
  size(): number;
  recheckSize(): number;
  /** Ranges that moved to the re-check because the queue was full, since start. */
  moved(): number;
}>;

/** Two ranges that touch, read the same way, as one. */
const joined = (a: AuditRange, b: AuditRange): AuditRange | undefined =>
  a.mode === b.mode && b.from === a.to + 1 ? { from: a.from, to: b.to, mode: a.mode } : undefined;

/**
 * A bounded queue of the ranges the audit has yet to compare, in flush order. Ranges the audit could not keep up with
 * are not dropped: the oldest wait in a second list of the same capacity, where touching ranges merge and, when even
 * that is full, the two oldest are replaced by the range that covers both (the audit then reads a little more, never
 * less).
 */
export function createAuditQueue(capacity: number): AuditQueue {
  if (!Number.isSafeInteger(capacity) || capacity < 1) throw new RangeError('capacity must be a positive integer');
  const waiting: AuditRange[] = [];
  const recheck: AuditRange[] = [];
  let moved = 0;
  return {
    push(range) {
      waiting.push(range);
      if (waiting.length <= capacity) return undefined;
      const oldest = waiting.shift() as AuditRange;
      moved++;
      const last = recheck.at(-1);
      const merged = last === undefined ? undefined : joined(last, oldest);
      if (merged !== undefined) recheck[recheck.length - 1] = merged;
      else recheck.push(oldest);
      if (recheck.length > capacity) {
        const [first, second] = recheck.splice(0, 2) as [AuditRange, AuditRange];
        recheck.unshift({ from: first.from, to: Math.max(first.to, second.to), mode: first.mode });
      }
      return oldest;
    },
    take({ auditorHead, lag, span }) {
      const first = waiting[0];
      if (first === undefined || first.to > auditorHead - lag) return null;
      // A range wider than the span is handed out a span at a time, so no audit reads more than the span.
      if (first.to - first.from + 1 > span) {
        waiting[0] = { ...first, from: first.from + span };
        return { ...first, to: first.from + span - 1 };
      }
      let taken = first;
      let count = 1;
      for (let next = waiting[count]; next !== undefined; next = waiting[count]) {
        const merged = joined(taken, next);
        if (merged === undefined || merged.to - merged.from + 1 > span || next.to > auditorHead - lag) break;
        taken = merged;
        count++;
      }
      waiting.splice(0, count);
      return taken;
    },
    takeRecheck(span) {
      const first = recheck[0];
      if (first === undefined) return null;
      if (first.to - first.from + 1 <= span) return recheck.shift() as AuditRange;
      const part = { ...first, to: first.from + span - 1 };
      recheck[0] = { ...first, from: part.to + 1 };
      return part;
    },
    restore(range) {
      let at = recheck.findIndex((held) => held.from > range.from);
      if (at === -1) at = recheck.length;
      recheck.splice(at, 0, range);
      if (recheck.length > capacity) {
        const [first, second] = recheck.splice(0, 2) as [AuditRange, AuditRange];
        recheck.unshift({ from: first.from, to: Math.max(first.to, second.to), mode: first.mode });
      }
    },
    oldestRecheck: () => (recheck.length === 0 ? undefined : Math.min(...recheck.map((range) => range.from))),
    oldestWaiting: () => (waiting.length === 0 ? undefined : Math.min(...waiting.map((range) => range.from))),
    size: () => waiting.length,
    recheckSize: () => recheck.length,
    moved: () => moved,
  };
}
