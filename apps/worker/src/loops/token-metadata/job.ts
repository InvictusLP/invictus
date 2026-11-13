import type { TokenMetadata } from '@invictus/chains';
import { type DB, readTokensWithoutDecimals, writeTokenFacts } from '@invictus/db';
import type { Kysely } from 'kysely';
import type { Handlers, Queues } from '../../queues.ts';
import { readTokenMetadataOnce, type TokenMetadataReport, type TokenMetadataSettings } from './run.ts';

export type TokenMetadataJobOptions = Readonly<{
  db: Kysely<DB>;
  queues: Queues;
  /** How each chain this process reads has its tokens read, by CAIP-2 id. */
  readers: ReadonlyMap<string, (addresses: readonly `0x${string}`[]) => Promise<TokenMetadata[]>>;
  settings: () => TokenMetadataSettings & Readonly<{ tick_ms: number }>;
  onReport: (report: TokenMetadataReport) => void;
}>;

/**
 * The `token-metadata` job: a tick per chain reads the decimals, symbol and name of the next ERC-20 tokens whose
 * decimals are not stored, from their own contracts, so their pools can be priced and quoted. Without the job an EVM
 * pool keeps swaps with no candles. A tick that finds no token starts the cycle over. Safe at any replica count: a
 * token's decimals are written once, and a second writer changes nothing.
 */
export function createTokenMetadata(options: TokenMetadataJobOptions) {
  const { db, readers, settings } = options;
  const cursors = new Map<string, string>();
  const failures = new Map<string, number>();

  const handler: NonNullable<Handlers['token-metadata']> = async ({ chain }) => {
    const reader = readers.get(chain);
    if (!reader) return;
    const report = await readTokenMetadataOnce({
      chain,
      settings: settings(),
      cursor: cursors.get(chain) ?? '0',
      failures,
      next: (after, limit) => readTokensWithoutDecimals(db, chain, after, limit),
      read: reader,
      write: (facts) => writeTokenFacts(db, facts),
    });
    cursors.set(chain, report.cursor);
    if (report.taken > 0) options.onReport(report);
  };

  return {
    handler,
    schedule: async () => {
      for (const chain of readers.keys())
        await options.queues.schedule('token-metadata', { chain, tick: 0 }, settings().tick_ms);
    },
  };
}
