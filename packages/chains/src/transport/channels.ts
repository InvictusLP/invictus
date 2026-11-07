import type { Tier } from './tiers.ts';

export const channels = ['live', 'backfill', 'send'] as const;
export type Channel = (typeof channels)[number];

/** Backfills wait for the first two tiers; the free and official tiers carry live reads and sending. */
export const channelTiers: Readonly<Record<Channel, readonly Tier[]>> = {
  live: ['primary', 'secondary', 'free', 'official'],
  backfill: ['primary', 'secondary'],
  send: ['primary', 'secondary', 'free', 'official'],
};
