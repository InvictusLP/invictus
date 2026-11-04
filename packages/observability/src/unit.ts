import type { Logger } from 'pino';
import { type Clock, systemClock } from './clock.ts';

export type Unit = {
  /** Adds facts gathered on the way (cache result, rows, retries). Later values win. */
  readonly add: (fields: Readonly<Record<string, unknown>>) => void;
  /** Writes the one line for the unit, with `duration_ms`. Call once. */
  readonly end: (level?: 'info' | 'warn' | 'error') => void;
};

/** One wide line per request, job attempt or batch, instead of many small ones. */
export function startUnit(logger: Logger, name: string, clock: Clock = systemClock): Unit {
  const startedAt = clock.now();
  const fields: Record<string, unknown> = {};
  let ended = false;
  return {
    add: (more) => void Object.assign(fields, more),
    end: (level = 'info') => {
      if (ended) throw new Error(`unit ${name} already ended`);
      ended = true;
      logger[level]({ ...fields, duration_ms: clock.now() - startedAt }, name);
    },
  };
}
