import { ChainError } from '../errors.ts';
import type { Tier } from './tiers.ts';

export const channels = ['live', 'backfill', 'send'] as const;
export type Channel = (typeof channels)[number];

/** Backfills wait for the first two tiers; the free and official tiers carry live reads and sending. */
export const channelTiers: Readonly<Record<Channel, readonly Tier[]>> = {
  live: ['primary', 'secondary', 'free', 'official'],
  backfill: ['primary', 'secondary'],
  send: ['primary', 'secondary', 'free', 'official'],
};

export type ChannelBudget = { readonly concurrency: number; readonly queue: number };

export type Limiter = { readonly run: <T>(fn: () => Promise<T>) => Promise<T> };

/** At most `concurrency` calls run; up to `queue` wait; a call past that is refused rather than buffered. */
export function createLimiter({ concurrency, queue }: ChannelBudget): Limiter {
  let active = 0;
  const waiting: Array<() => void> = [];
  return {
    async run(fn) {
      if (active < concurrency) active += 1;
      else if (waiting.length >= queue) throw new ChainError('saturated', 'Channel is full');
      else await new Promise<void>((resolve) => waiting.push(resolve));
      try {
        return await fn();
      } finally {
        // A waiting call takes this slot over, so `active` stays counted.
        const next = waiting.shift();
        if (next) next();
        else active -= 1;
      }
    },
  };
}
