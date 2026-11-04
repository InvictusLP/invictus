import { type Ctx, handler, type Output } from '../../http/bind.ts';

type StatusAnswer = Output<'getNetworkStatus'>;

/** A figure with its state: seen at a time, or absent with the reason. */
type Figure<T> =
  | { status: 'exact' | 'stale'; value: T; observedAt: number }
  | { status: 'unavailable'; reason: string };

const CHAINS = `
SELECT c.caip2, t.symbol,
       p.price_usd::text AS price, p.state AS price_state, p.reason AS price_reason,
       extract(epoch FROM p.observed_at)::bigint AS price_at,
       h.swap_gas_usd::text AS gas, extract(epoch FROM h.updated_at)::bigint AS gas_at
FROM network.chains c
LEFT JOIN asset.tokens t ON t.chain_no = c.chain_no AND t.standard = 'native'
LEFT JOIN asset.prices p ON p.token_id = t.token_id
LEFT JOIN network.heads h ON h.chain_no = c.chain_no
WHERE c.enabled
ORDER BY c.chain_no`;

const RPCS = `
SELECT c.caip2, r.provider AS id, r.name, r.latency_ms, extract(epoch FROM r.checked_at)::bigint AS at
FROM network.rpc_health r
JOIN network.chains c USING (chain_no)
WHERE c.enabled
ORDER BY c.chain_no, r.latency_ms NULLS LAST, r.provider`;

type ChainRow = {
  caip2: string;
  symbol: string | null;
  price: string | null;
  price_state: string | null;
  price_reason: string | null;
  price_at: string | null;
  gas: string | null;
  gas_at: string | null;
};
type RpcRow = { caip2: string; id: string; name: string; latency_ms: number | null; at: string };

/** A figure observed at `at` (Unix seconds): exact while fresh, stale past `staleAfter`. */
const seen = <T>(value: T, at: string, now: number, staleAfter: number): Figure<T> => {
  const observedAt = Number(at);
  return { status: now - observedAt > staleAfter ? 'stale' : 'exact', value, observedAt };
};

const missing = (reason: string): Figure<never> => ({ status: 'unavailable', reason });

function price(row: ChainRow, now: number, staleAfter: number): Figure<string> {
  if (row.price === null || row.price_at === null) return missing(row.price_reason ?? 'no price yet');
  if (row.price_state === 'stale') return { status: 'stale', value: row.price, observedAt: Number(row.price_at) };
  return row.price_state === 'exact' ? seen(row.price, row.price_at, now, staleAfter) : missing('sources disagree');
}

/** The answer from the two reads; a chain whose native coin has no symbol is left out rather than invented. */
export function networkStatus(
  chains: readonly ChainRow[],
  rpcs: readonly RpcRow[],
  now: number,
  staleAfter: number,
): StatusAnswer {
  return {
    chains: chains.flatMap((row) =>
      row.symbol === null
        ? []
        : [
            {
              chain: row.caip2,
              native: { symbol: row.symbol, priceUsd: price(row, now, staleAfter) },
              gasUsd:
                row.gas === null || row.gas_at === null
                  ? missing('not measured yet')
                  : seen(row.gas, row.gas_at, now, staleAfter),
              rpcs: rpcs
                .filter((rpc) => rpc.caip2 === row.caip2)
                .slice(0, 8)
                .map(({ id, name, latency_ms, at }) => ({
                  id,
                  name,
                  latencyMs:
                    latency_ms === null ? missing('the last check failed') : seen(latency_ms, at, now, staleAfter),
                })),
            },
          ],
    ),
    asOf: Math.floor(now),
  };
}

const MAX_AGE_SECONDS = 2;

/** Per chain: the native coin's price, what an ordinary swap costs in gas, and each provider's latency. */
export const getNetworkStatus = handler(
  'getNetworkStatus',
  async ({ services, settings, clock }: Ctx) => {
    const [chains, rpcs] = await Promise.all([
      services.pool.query<ChainRow>(CHAINS),
      services.pool.query<RpcRow>(RPCS),
    ]);
    return networkStatus(
      chains.rows,
      rpcs.rows,
      Math.floor(clock.now() / 1000),
      settings()['api.network'].staleAfterSeconds,
    );
  },
  {
    maxAgeSeconds: MAX_AGE_SECONDS,
    staleWhileRevalidateSeconds: 10,
    version: ({ clock }) => String(Math.floor(clock.now() / (MAX_AGE_SECONDS * 1000))),
  },
);
