import type { TokenList } from '@invictus/contracts';
import { chainIdOf } from '@invictus/core';
import { searchText } from '@invictus/data';
import { type Ctx, handler } from '../../http/bind.ts';
import { addressText, fromBase58 } from '../../reads/address.ts';
import { type Freshness, priceFigure } from '../../reads/figure.ts';

const REGISTRY = `
SELECT ch.caip2, t.address, t.symbol, t.name, t.logo_url, t.decimals, t.standard, g.class AS group_class,
       p.price_usd::text AS price, p.state, p.reason, extract(epoch FROM p.observed_at)::bigint AS at
FROM asset.tokens t
JOIN network.chains ch ON ch.chain_no = t.chain_no AND ch.enabled
LEFT JOIN asset.groups g ON g.group_id = t.group_id
LEFT JOIN asset.prices p ON p.token_id = t.token_id
WHERE ch.caip2 = $1 AND (t.standard = 'native' OR t.trust_tier = 'trusted')
  AND t.symbol IS NOT NULL AND t.name IS NOT NULL AND t.decimals IS NOT NULL
  AND ($2::text IS NULL OR t.symbol ILIKE $2 OR t.name ILIKE $2 OR encode(t.address, 'hex') LIKE $3
       OR t.address = $5::bytea)
ORDER BY (t.standard = 'native') DESC, coalesce(g.class = 'stable', false) DESC, t.symbol, t.token_id
LIMIT $4`;

type TokenRow = {
  caip2: string;
  address: Buffer | null;
  symbol: string | null;
  name: string | null;
  logo_url: string | null;
  decimals: number | null;
  standard: string;
  group_class: string | null;
  price: string | null;
  state: string | null;
  reason: string | null;
  at: string | null;
};

const LOGO = /^[0-9a-f]{64}$/;

/** A `LIKE` pattern matching `text` anywhere, with its own `%` and `_` taken literally. */
const containing = (text: string): string => `%${text.replace(/[\\%_]/g, '\\$&')}%`;

/** The registry's tokens with their tier and price. */
function tokenList(chain: TokenList['chain'], rows: readonly TokenRow[], fresh: Freshness): TokenList {
  const tokens = rows.flatMap((row) => {
    // The query already leaves out a token without these, before the limit; this narrows their types.
    if (!row.symbol || !row.name || row.decimals === null) return [];
    return [
      {
        chain,
        address: row.address ? addressText(row.caip2, row.address) : null,
        symbol: row.symbol,
        name: row.name,
        logo: row.logo_url && LOGO.test(row.logo_url) ? row.logo_url : null,
        decimals: row.decimals,
        tier: row.standard === 'native' ? 'native' : row.group_class === 'stable' ? 'stable' : 'trusted',
        priceUsd: priceFigure(row, fresh),
      } as const,
    ];
  });
  return { chain, tokens, asOf: fresh.now };
}

const MAX_AGE_SECONDS = 30;

/** The trusted token registry of one chain, from `asset.tokens` and `asset.prices`. */
export const listTokens = handler(
  'listTokens',
  async ({ services, settings, clock }: Ctx, { query }) => {
    const text = searchText(query.q.trim());
    const hex = text.toLowerCase().replace(/^0x/, '');
    const chain = chainIdOf(query.chain);
    const { rows } = await services.pool.query<TokenRow>(REGISTRY, [
      chain,
      text === '' ? null : containing(text),
      /^[0-9a-f]+$/.test(hex) ? `${hex}%` : null,
      query.limit,
      chain.startsWith('solana:') ? (fromBase58(text) ?? null) : null,
    ]);
    const now = Math.floor(clock.now() / 1000);
    return tokenList(query.chain, rows, { now, staleAfter: settings()['api.market'].staleAfterSeconds });
  },
  {
    maxAgeSeconds: MAX_AGE_SECONDS,
    staleWhileRevalidateSeconds: 300,
    version: ({ clock }) => String(Math.floor(clock.now() / (MAX_AGE_SECONDS * 1000))),
  },
);
