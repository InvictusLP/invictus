import { type Ctx, handler, type Output } from '../../http/bind.ts';
import { type Freshness, priceFigure } from '../../reads/figure.ts';
import { tokenRef } from '../../reads/token-page.ts';
import { accountWalletOf, type WalletRow } from '../../reads/wallet.ts';
import { percentOf, sumWorth, usdOf, type Worth, worthOf } from '../../reads/worth.ts';

type Wallets = Output<'listWallets'>['wallets'];

const WALLETS = `
SELECT id, vm, address, kind, label, privy_wallet_id
FROM wallet.wallets WHERE removed_at IS NULL AND kind <> 'watch' ORDER BY created_at, id LIMIT 20`;

// The registry's tokens a wallet holds, the largest value first, a hundred to a wallet. What is held for an operation
// in flight is the sum of its open reservations. A price is as old as the older of it and the balance it values.
const HOLDINGS = `
SELECT * FROM (
  SELECT b.wallet_id, ch.caip2, t.address AS token_address, t.symbol, t.name, t.logo_url, t.decimals, t.issuance,
         b.amount::text AS amount, coalesce(r.reserved, 0)::text AS reserved,
         p.price_usd::text AS price, p.state, p.reason, extract(epoch FROM least(p.observed_at, b.observed_at))::bigint AS at,
         row_number() OVER (PARTITION BY b.wallet_id
           ORDER BY b.amount * p.price_usd / 10::numeric ^ t.decimals DESC NULLS LAST, t.token_id) AS rank
  FROM portfolio.balances b
  JOIN asset.tokens t ON t.token_id = b.token_id
  JOIN network.chains ch ON ch.chain_no = t.chain_no AND ch.enabled
  LEFT JOIN asset.prices p ON p.token_id = b.token_id
  LEFT JOIN LATERAL (
    SELECT sum(x.amount) AS reserved FROM execution.reservations x
    WHERE x.wallet_id = b.wallet_id AND x.token_id = b.token_id AND x.released_at IS NULL) r ON true
  WHERE b.wallet_id = ANY($1) AND b.amount > 0 AND (t.standard = 'native' OR t.trust_tier = 'trusted')
    AND t.symbol IS NOT NULL AND t.name IS NOT NULL AND t.decimals IS NOT NULL) held
WHERE rank <= 100
ORDER BY wallet_id, rank`;

type Holding = {
  wallet_id: string;
  caip2: string;
  token_address: Buffer | null;
  symbol: string | null;
  name: string | null;
  logo_url: string | null;
  decimals: number | null;
  issuance: 'canonical' | 'bridged' | null;
  amount: string;
  reserved: string;
  price: string | null;
  state: string | null;
  reason: string | null;
  at: string | null;
};

function holdingOf(row: Holding, fresh: Freshness): { holding: Wallets[number]['holdings'][number]; worth: Worth }[] {
  const token = tokenRef({ ...row, address: row.token_address });
  if (!token) return [];
  const amount = BigInt(row.amount);
  const reserved = BigInt(row.reserved);
  const price = priceFigure(row, fresh);
  const worth = worthOf(amount, token.decimals, price);
  return [
    {
      worth,
      holding: {
        token,
        issuance: row.issuance,
        amount: row.amount,
        reserved: row.reserved,
        available: String(amount > reserved ? amount - reserved : 0n),
        // No operation moves tokens between chains yet, so nothing is on its way to a wallet.
        inTransit: '0',
        priceUsd: price,
        valueUsd: usdOf(worth),
        percent: null,
      },
    },
  ];
}

/** The account's wallets and the registry tokens each holds, from the balances the worker stored. */
export const listWallets = handler(
  'listWallets',
  async ({ settings, clock }: Ctx, _input, call): Promise<Output<'listWallets'>> => {
    const { wallets, holdings } = await call.db(call.principal(), async (client) => {
      const wallets = (await client.query<WalletRow & { id: string }>(WALLETS)).rows;
      const holdings = (await client.query<Holding>(HOLDINGS, [wallets.map((wallet) => wallet.id)])).rows;
      return { wallets, holdings };
    });
    const now = Math.floor(clock.now() / 1000);
    const fresh = { now, staleAfter: settings()['api.market'].staleAfterSeconds };
    const shown = wallets.map((wallet) => {
      const held = holdings.filter((row) => row.wallet_id === wallet.id).flatMap((row) => holdingOf(row, fresh));
      const worth = sumWorth(
        held.map((one) => one.worth),
        now,
      );
      return {
        worth,
        wallet: {
          ...accountWalletOf(wallet),
          valueUsd: usdOf(worth),
          percent: null as string | null,
          holdings: held.map(({ holding, worth: part }) => ({ ...holding, percent: percentOf(part, worth) })),
        },
      };
    });
    const total = sumWorth(
      shown.map((one) => one.worth),
      now,
    );
    return {
      totalUsd: usdOf(total),
      wallets: shown.map(({ wallet, worth }) => ({ ...wallet, percent: percentOf(worth, total) })),
      asOf: now,
    };
  },
);
