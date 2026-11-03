import type { AttentionLevel, GroupMode } from '@invictus/contracts/internal';
import type { ActivityClass } from './rate.ts';

/** Longest wait, in milliseconds, from settings. */
export type WaitBounds = Readonly<{
  /** For a `delta` group after its pool's event, by the pool's class. */
  delta: Readonly<Record<ActivityClass, number>>;
  /** For a `none` group, by attention. */
  none: Readonly<Record<AttentionLevel, number>>;
}>;

/**
 * How long a group may wait before it is read again: never on a timer for `exact` (null), by class for `delta`, by
 * attention for `none`.
 */
export function waitBound(
  mode: GroupMode,
  cls: ActivityClass,
  attention: AttentionLevel,
  bounds: WaitBounds,
): number | null {
  if (mode === 'exact') return null;
  return mode === 'delta' ? bounds.delta[cls] : bounds.none[attention];
}
