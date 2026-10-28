// A pool by its identity: the path of its API, the topic of its live state, and its row in a list the tab already read.
import type { Subject } from '@/internal/schemas/private';
import type { PoolPage, PoolSummary } from '@/internal/schemas/public';

type Identity = PoolSummary['identity'];

const partsOf = (identity: Identity) => [
  identity.chain,
  identity.protocol,
  identity.variant,
  identity.deployment,
  identity.poolKey.value,
];

/** One key per pool, for the query cache: the five parts of its link. */
export const poolKeyOf = (identity: Identity) => partsOf(identity).join('/');
/** The pool as an operation's subject. */
export const poolSubject = (identity: Identity): Subject => ({ type: 'pool', id: poolKeyOf(identity) });
/** The path of the pool under `/v1/pools`. */
export const poolPath = (identity: Identity) => `/v1/pools/${partsOf(identity).map(encodeURIComponent).join('/')}`;
/** The topic of the pool's live state. */
export const poolTopic = (identity: Identity) => `pool/${poolKeyOf(identity)}`;

const sameIdentity = (a: Identity, b: Identity) =>
  a.chain === b.chain &&
  a.protocol === b.protocol &&
  a.variant === b.variant &&
  a.deployment === b.deployment &&
  a.poolKey.kind === b.poolKey.kind &&
  a.poolKey.value === b.poolKey.value;

/**
 * The pool's row from the pages of a list already in the cache, so the workstation paints at once and asks only for
 * what a row lacks (docs/cost.md, "Freshness budget"). When several pages hold it, the newest answer wins. `pages` are
 * the entries of the query cache under the list's key, in whatever shape the list keeps.
 */
export const listedRow = (pages: readonly (readonly [unknown, unknown])[], identity: Identity) => {
  let best: { row: PoolSummary; asOf: number } | null = null;
  for (const [, data] of pages) {
    const page = data as PoolPage | undefined;
    if (!page || !Array.isArray(page.items)) continue;
    const row = page.items.find((item) => sameIdentity(item.identity, identity));
    if (row && (!best || page.asOf > best.asOf)) best = { row, asOf: page.asOf };
  }
  return best;
};
