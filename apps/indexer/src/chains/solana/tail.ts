import type { SolanaAccount } from '@invictus/chains';
import type { SolanaSettings } from './settings.ts';

/** `getMultipleAccounts` answers at most this many keys. */
const BATCH = 100;

export type TailState = 'live' | 'degraded';

/** An account whose bytes differ from the last read, with the slot it was read at; `null` is a closed account. */
export type AccountChange = Readonly<{ key: string; slot: number; account: SolanaAccount | null }>;

export type TailRead = (
  keys: readonly string[],
  minSlot: number | undefined,
) => Promise<{ readonly slot: number; readonly accounts: readonly (SolanaAccount | null)[] }>;

export type PollResult = Readonly<{
  state: TailState;
  /** The highest slot any read of this poll answered at; `undefined` when every read failed. */
  slot: number | undefined;
  changed: readonly AccountChange[];
  /** The first failure of this poll, reported and counted, never dropped. */
  failure?: unknown;
}>;

const same = (a: SolanaAccount | null, b: SolanaAccount | null): boolean =>
  a === null || b === null
    ? a === b
    : a.lamports === b.lamports && a.owner === b.owner && Buffer.compare(a.data, b.data) === 0;

/**
 * Follows a bounded set of accounts by reading them in batches of 100 (⌈n/100⌉ calls per poll, never one per pool)
 * and reporting those whose bytes changed. Each notification of a Solana account carries the whole state, so a missed
 * poll delays a change to the next one instead of corrupting it. After `degradedAfter` failed polls in a row the tail
 * follows only the first `degradedMaxTailed` keys (the hottest, by the caller's order) until a read succeeds.
 */
export function createAccountTail(options: { read: TailRead; settings: () => SolanaSettings }) {
  let watched: readonly string[] = [];
  let state: TailState = 'live';
  let failures = 0;
  let slot: number | undefined;
  const last = new Map<string, SolanaAccount | null>();

  const active = (): readonly string[] => {
    const { maxTailed, degradedMaxTailed } = options.settings();
    return watched.slice(0, state === 'degraded' ? degradedMaxTailed : maxTailed);
  };

  return {
    /** Replaces the watched keys, hottest first; returns how many the cap leaves out. State of dropped keys is freed. */
    watch(keys: readonly string[]): number {
      watched = [...new Set(keys)];
      const kept = new Set(watched.slice(0, options.settings().maxTailed));
      for (const key of last.keys()) if (!kept.has(key)) last.delete(key);
      return Math.max(0, watched.length - kept.size);
    },
    state: (): TailState => state,
    async poll(): Promise<PollResult> {
      const keys = active();
      const changed: AccountChange[] = [];
      let polledSlot: number | undefined;
      let failure: unknown;
      for (let i = 0; i < keys.length; i += BATCH) {
        const batch = keys.slice(i, i + BATCH);
        try {
          const answer = await options.read(batch, slot);
          if (answer.accounts.length !== batch.length) {
            throw new Error(`Expected ${batch.length} accounts, received ${answer.accounts.length}`);
          }
          polledSlot = Math.max(polledSlot ?? 0, answer.slot);
          batch.forEach((key, at) => {
            const account = answer.accounts[at] ?? null;
            if (!last.has(key) || !same(last.get(key) ?? null, account)) {
              last.set(key, account);
              changed.push({ key, slot: answer.slot, account });
            }
          });
        } catch (error) {
          failure ??= error;
        }
      }
      if (failure === undefined) {
        failures = 0;
        state = 'live';
      } else if (++failures >= options.settings().degradedAfter) state = 'degraded';
      if (polledSlot !== undefined) slot = Math.max(slot ?? 0, polledSlot);
      return { state, slot: polledSlot, changed, ...(failure !== undefined && { failure }) };
    },
  };
}
