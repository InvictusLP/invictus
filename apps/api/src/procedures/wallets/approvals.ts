import { chainIdOf, createRatio, formatRatio, multiplyRatios, parseRatio } from '@invictus/core';
import { type Ctx, handler, type Output } from '../../http/bind.ts';
import { AppError } from '../../http/problem.ts';
import { addressText } from '../../reads/address.ts';
import { type Freshness, priceFigure } from '../../reads/figure.ts';
import { offsetOf } from '../../reads/offset.ts';
import { tokenRef } from '../../reads/token-page.ts';
import { walletKeyOf } from '../../reads/wallet.ts';

const LOCK = `
SELECT id FROM wallet.wallets WHERE vm = $1 AND address = $2 AND removed_at IS NULL AND kind <> 'watch'`;

// What the spender could take is the allowance up to what the wallet holds, valued at the token's price. The sort key
// divides inexactly in its last places, which cannot change an order; the figure on the wire is worked out exactly.
const READ = `
SELECT ch.caip2, t.address AS token_address, t.symbol, t.name, t.logo_url, t.decimals,
       a.spender, a.via, a.amount::text AS allowance, extract(epoch FROM a.expires_at)::bigint AS expires,
       extract(epoch FROM a.observed_at)::bigint AS since,  -- when the indexer last read it
       LEAST(a.amount, coalesce(b.amount, 0))::text AS reachable,
       p.price_usd::text AS price, p.state, p.reason, extract(epoch FROM p.observed_at)::bigint AS at
FROM portfolio.approvals a
JOIN asset.tokens t ON t.token_id = a.token_id
JOIN network.chains ch ON ch.chain_no = t.chain_no AND ch.enabled
LEFT JOIN portfolio.balances b ON b.wallet_id = a.wallet_id AND b.token_id = a.token_id
LEFT JOIN asset.prices p ON p.token_id = a.token_id
WHERE a.wallet_id = $1 AND a.amount > 0 AND ($2::text IS NULL OR ch.caip2 = $2)
  AND (a.expires_at IS NULL OR a.expires_at > now())
ORDER BY LEAST(a.amount, coalesce(b.amount, 0)) * p.price_usd / 10::numeric ^ t.decimals DESC NULLS LAST,
         a.token_id, a.spender, a.via
LIMIT $3 OFFSET $4`;

type Row = {
  caip2: string;
  token_address: Buffer | null;
  symbol: string | null;
  name: string | null;
  logo_url: string | null;
  decimals: number | null;
  spender: Buffer;
  via: 'direct' | 'permit2' | 'spl-delegate';
  allowance: string;
  expires: string | null;
  since: string;
  reachable: string;
  price: string | null;
  state: string | null;
  reason: string | null;
  at: string | null;
};

/** An allowance this large, as a part of what its kind can hold, is no practical limit. */
const CEILING = { direct: 2n ** 256n, permit2: 2n ** 160n, 'spl-delegate': 2n ** 64n } as const;
const unlimited = (via: Row['via'], allowance: string) => BigInt(allowance) >= CEILING[via] / 2n;

const PLACES = 6;

function valueAtRisk(row: Row & { decimals: number }, fresh: Freshness) {
  const price = priceFigure(row, fresh);
  if (price.status !== 'exact' && price.status !== 'stale') return price;
  const tokens = createRatio(BigInt(row.reachable), 10n ** BigInt(row.decimals));
  return {
    status: price.status,
    value: formatRatio(multiplyRatios(tokens, parseRatio(price.value)), PLACES, 'toward-zero'),
    observedAt: price.observedAt,
  };
}

/** One approval as the wire names it, or none when the token lacks what the wire needs to name it. */
function approval(row: Row, fresh: Freshness): Output<'listApprovals'>['items'] {
  const token = tokenRef({ ...row, address: row.token_address });
  if (!token) return [];
  return [
    {
      chain: token.chain,
      token,
      spender: { address: addressText(row.caip2, row.spender), label: null },
      via: row.via,
      allowance: row.allowance,
      unlimited: unlimited(row.via, row.allowance),
      expiresAt: row.expires === null ? null : Number(row.expires),
      valueAtRiskUsd: valueAtRisk({ ...row, decimals: token.decimals }, fresh),
      since: Number(row.since),
    },
  ];
}

/** What may spend the wallet's tokens: nonzero, unexpired approvals the indexer read, the largest value first. */
export const listApprovals = handler(
  'listApprovals',
  async ({ settings, clock }: Ctx, { path, query }, call): Promise<Output<'listApprovals'>> => {
    const key = walletKeyOf(path.id);
    const offset = offsetOf(query.cursor);
    const chain = query.chain === undefined ? null : chainIdOf(query.chain);
    const rows = key
      ? await call.db(call.principal(), async (client) => {
          const wallet = (await client.query<{ id: string }>(LOCK, [key.vm, key.address])).rows[0];
          if (!wallet) return undefined;
          return (await client.query<Row>(READ, [wallet.id, chain, query.limit + 1, offset])).rows;
        })
      : undefined;
    if (!rows) throw new AppError(404, 'not_found', 'Not found');
    const now = Math.floor(clock.now() / 1000);
    const fresh = { now, staleAfter: settings()['api.market'].staleAfterSeconds };
    return {
      items: rows.slice(0, query.limit).flatMap((row) => approval(row, fresh)),
      nextCursor: rows.length > query.limit ? String(offset + query.limit) : null,
      asOf: now,
    };
  },
);
