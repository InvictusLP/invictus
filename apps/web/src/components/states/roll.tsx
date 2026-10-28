'use client';

import { useEffect, useState } from 'react';
import { cn } from '@/lib/cn';
import { usePreferences } from '@/providers/preferences';

/** How long the digits take to roll, a little longer than the animation itself. */
const ROLL_MS = 450;

type RollState = {
  text: string;
  amount: string | null;
  before: string;
  direction: 'up' | 'down' | null;
  rolls: number;
};

/**
 * A figure whose digits roll when it changes (DESIGN.md 7, Live values): up from below when the figure rose, down
 * from above when it fell. Only the characters that changed move, so `$1.24M` to `$1.27M` rolls one digit. Nothing
 * around the figure changes: no fill, no tint, no shift. `amount` is the exact value the text stands for; it is
 * compared as a number only to tell up from down. Between two changes the figure is plain text.
 */
export function Roll({ text, amount }: { text: string; amount: string | null }) {
  const { flash: enabled } = usePreferences();
  const [last, setLast] = useState<RollState>({ text, amount, before: text, direction: null, rolls: 0 });
  let current = last;
  if (last.text !== text) {
    const delta = Number(amount) - Number(last.amount);
    const direction = amount === null || last.amount === null || !delta ? null : delta > 0 ? 'up' : 'down';
    // State is corrected while rendering, which React allows for a value derived from the previous render.
    current = { text, amount, before: last.text, direction, rolls: last.rolls + (direction ? 1 : 0) };
    setLast(current);
  }
  const { rolls } = current;
  useEffect(() => {
    if (rolls === 0) return;
    const timer = window.setTimeout(() => setLast((state) => ({ ...state, direction: null })), ROLL_MS);
    return () => window.clearTimeout(timer);
  }, [rolls]);

  if (!enabled || !current.direction) return text;
  // Characters are compared from the right, where the digits of two figures of different length line up.
  const offset = current.before.length - text.length;
  return (
    <span aria-label={text} role="img" className="inline-flex">
      {[...text].map((char, index) => {
        const changed = current.before[index + offset] !== char;
        return (
          <span
            // biome-ignore lint/suspicious/noArrayIndexKey: fixed digit slots are keyed by animation generation and place.
            key={`${current.rolls}-${index}`}
            aria-hidden
            className={cn(changed && (current.direction === 'up' ? 'animate-roll-up' : 'animate-roll-down'))}
          >
            {char}
          </span>
        );
      })}
    </span>
  );
}
