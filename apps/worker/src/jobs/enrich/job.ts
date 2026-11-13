import { type ChainSlug, slugOf } from '@invictus/core';
import { type DB, readTokenByAddress, type TokenEnrichment, writeTokenEnrichment } from '@invictus/db';
import { fromBase58 } from '@invictus/protocols';
import {
  type Answered,
  type Deps,
  geckoterminalTokenDisplay,
  isTransient,
  jupiterToken,
  trustWalletDisplay,
} from '@invictus/providers';
import type { Kysely } from 'kysely';
import type { Handlers } from '../../queues.ts';

type EnrichReport = {
  token: string;
  /** The sources that answered and were stored. */
  stored: readonly string[];
  /** The sources with no figure for the token, with the reason; nothing is written for them. */
  unavailable: readonly { source: string; reason: string }[];
};

export type EnrichJobOptions = Readonly<{
  db: Kysely<DB>;
  fetchDeps: Deps;
  onReport: (report: EnrichReport) => void;
}>;

/** The bytes of a token key as hex: `0x…` on an EVM chain, base58 on Solana; undefined when it is neither. */
const addressHex = (vm: 'evm' | 'svm', key: string): string | undefined => {
  if (vm === 'evm') return /^0x[0-9a-fA-F]{40}$/.test(key) ? key.slice(2).toLowerCase() : undefined;
  const bytes = fromBase58(key);
  return bytes?.length === 32 ? Buffer.from(bytes).toString('hex') : undefined;
};

/**
 * The `enrich` job. A `token.discovered` event reads what the token declares about itself (description, websites,
 * socials; for a Solana token also its creation time and launchpad) and stores each declarer's answer as its own
 * `asset.metadata` row, with the token's creation time when a provider gives it. A source with no figure writes
 * nothing; a rate limit, a refusal or a server error throws, so the queue asks again after its backoff. The text is
 * untrusted and stored as text. A `pool.discovered` event has nothing to enrich here. Safe to run twice: a source has
 * one row per token, an older read never replaces a newer one, and the creation time fills an empty field only.
 */
export function createEnrich(options: EnrichJobOptions) {
  const handler: NonNullable<Handlers['enrich']> = async ({ event }) => {
    if (event.type !== 'token.discovered') return;
    const vm = event.chain.startsWith('solana:') ? 'svm' : 'evm';
    const hex = addressHex(vm, event.token);
    // A key that is not an address (the native coin has none) has nothing to look up; a retry cannot fix it.
    if (hex === undefined) return;
    const found = await readTokenByAddress(options.db, event.chain, hex);
    if (found === undefined) throw new Error(`token ${event.token} is not stored yet`);

    const chain = slugOf(event.chain) as ChainSlug;
    const [display, listed, launch] = await Promise.all([
      geckoterminalTokenDisplay(options.fetchDeps, chain, event.token),
      trustWalletDisplay(options.fetchDeps, chain, event.token),
      found.vm === 'svm' ? jupiterToken(options.fetchDeps, event.token) : undefined,
    ]);

    const declared: TokenEnrichment['declared'][number][] = [];
    const unavailable: EnrichReport['unavailable'][number][] = [];
    let createdOnChainAt: Date | null = null;
    // A transient refusal throws so the queue retries; any other missing figure is recorded in the report only.
    const read = <T>(source: string, answered: Answered<T> | undefined): { value: T; at: Date } | undefined => {
      if (answered === undefined) return undefined;
      const { reading } = answered;
      if ('value' in reading) return { value: reading.value, at: new Date(reading.observedAt * 1000) };
      if (isTransient(reading.unavailable)) throw new Error(`${source}: ${reading.unavailable}`);
      unavailable.push({ source, reason: reading.unavailable });
      return undefined;
    };
    const shown = read('geckoterminal', display);
    if (shown) declared.push({ source: 'geckoterminal', fetchedAt: shown.at, extra: shown.value });
    const trusted = read('trust-wallet', listed);
    if (trusted) declared.push({ source: 'trust-wallet', fetchedAt: trusted.at, extra: trusted.value });
    const launched = read('jupiter', launch);
    if (launched?.value.launchpad !== undefined)
      declared.push({ source: 'jupiter', fetchedAt: launched.at, extra: { launchpad: launched.value.launchpad } });
    if (launched?.value.createdAt !== undefined) createdOnChainAt = new Date(launched.value.createdAt * 1000);
    if (declared.length > 0 || createdOnChainAt !== null)
      await writeTokenEnrichment(options.db, { tokenId: found.token_id, declared, createdOnChainAt });
    options.onReport({ token: event.token, stored: declared.map((row) => row.source), unavailable });
  };
  return { handler };
}
