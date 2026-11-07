import { chainIdOf } from '@invictus/core';
import { type Ctx, handler } from '../../http/bind.ts';
import { AppError } from '../../http/problem.ts';
import { fromBase58 } from '../../reads/address.ts';
import { type RiskRow, type TokenRow, tokenPage } from '../../reads/token-page.ts';

const MAX_AGE_SECONDS = 30;

const READ = `
SELECT ch.caip2, t.address, t.symbol, t.name, t.logo_url, t.decimals, t.standard, t.trust_tier, g.class AS group_class,
       p.price_usd::text AS price, p.state, p.reason, extract(epoch FROM p.observed_at)::bigint AS at,
       coalesce((
         SELECT jsonb_agg(jsonb_build_object('source', r.source, 'buy_tax_bps', r.buy_tax_bps,
                 'sell_tax_bps', r.sell_tax_bps, 'findings', r.findings, 'at', extract(epoch FROM r.checked_at)::bigint) ORDER BY r.source)
         FROM asset.risks r WHERE r.token_id = t.token_id), '[]'::jsonb) AS risks
FROM asset.tokens t
JOIN network.chains ch ON ch.chain_no = t.chain_no AND ch.enabled
LEFT JOIN asset.groups g ON g.group_id = t.group_id
LEFT JOIN asset.prices p ON p.token_id = t.token_id
WHERE ch.caip2 = $1 AND t.address = $2`;

/** The bytes a token address names on its chain, or undefined when the text is not an address of that chain. */
function referenceOf(chain: string, text: string): Buffer | undefined {
  if (chain.startsWith('solana:')) return fromBase58(text);
  return /^0x[0-9a-fA-F]{40}$/.test(text) ? Buffer.from(text.slice(2), 'hex') : undefined;
}

/**
 * One token by its address: its tier on the registry, the security the checkers stored, its price. Only what the
 * stored tables hold is answered; an address they do not hold is a 404. Nothing is written and no third party is asked.
 */
export const getToken = handler(
  'getToken',
  async ({ services, settings, clock }: Ctx, { path }) => {
    const chain = chainIdOf(path.chain);
    const reference = referenceOf(chain, path.address);
    const { rows } = reference
      ? await services.pool.query<TokenRow & { risks: RiskRow[] }>(READ, [chain, reference])
      : { rows: [] };
    const row = rows[0];
    const { staleAfterSeconds, securityStaleAfterSeconds } = settings()['api.market'];
    const page =
      row &&
      tokenPage(
        row,
        row.risks,
        { now: Math.floor(clock.now() / 1000), staleAfter: staleAfterSeconds },
        securityStaleAfterSeconds,
      );
    if (!page) throw new AppError(404, 'not_found', 'No such token');
    return page;
  },
  {
    maxAgeSeconds: MAX_AGE_SECONDS,
    staleWhileRevalidateSeconds: 300,
    version: ({ clock }) => String(Math.floor(clock.now() / (MAX_AGE_SECONDS * 1000))),
  },
);
