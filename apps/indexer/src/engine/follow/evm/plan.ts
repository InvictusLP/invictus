export type Range = Readonly<{ from: number; to: number }>;

/**
 * The next block range to read: from the block after the checkpoint, at most `span` blocks, never past `head - margin`.
 * Null when there is nothing new.
 */
export function nextRange(input: { checkpoint: number; head: number; margin: number; span: number }): Range | null {
  const { checkpoint, head, margin, span } = input;
  if (!Number.isSafeInteger(span) || span < 1) throw new RangeError('span must be a positive integer');
  const top = head - margin;
  if (top <= checkpoint) return null;
  return { from: checkpoint + 1, to: Math.min(top, checkpoint + span) };
}

/** Multiplicative decrease after an answer that was too large. */
export const shrinkSpan = (span: number): number => Math.max(1, Math.floor(span / 2));

/** Additive increase after an answer that was not. */
export const growSpan = (span: number, step: number, max: number): number => Math.min(max, span + step);
