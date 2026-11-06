import { searchText } from '@invictus/data';
import { fromBase58 } from './address.ts';
import { CARD_COLUMNS, CARD_JOINS, WINDOW_COLUMNS } from './discover.ts';

/** A pool whose tokens lack a symbol, name or decimals has no valid hit: left out here, so it takes no slot of the limit. */
const SHOWABLE = `bt.symbol IS NOT NULL AND bt.name IS NOT NULL AND bt.decimals IS NOT NULL
  AND qt.symbol IS NOT NULL AND qt.name IS NOT NULL AND qt.decimals IS NOT NULL`;

/** A `LIKE` pattern's own `%`, `_` and `\` taken literally. */
const literal = (text: string): string => text.replace(/[\\%_]/g, '\\$&');

/** The bytes a token or pool address names on any chain: `0x` hex of 20 or 32 bytes, or a base58 account. */
function referenceOf(text: string): Buffer | undefined {
  if (/^0x(?:[0-9a-fA-F]{40}|[0-9a-fA-F]{64})$/.test(text)) return Buffer.from(text.slice(2), 'hex');
  return fromBase58(text);
}

/**
 * The search: the deepest pools for an empty text, the pools at an address for an address, else the pools of a pair
 * by symbols (`A/B`, `A B`) or of one symbol. Better matches first, then by liquidity, so the order is stable. Every
 * value is a parameter; the symbol and address indexes serve each branch.
 */
export function searchQuery(rawText: string, limit: number): { text: string; values: unknown[] } {
  const values: unknown[] = [];
  const param = (value: unknown, cast = ''): string => `$${values.push(value)}${cast}`;
  const text = searchText(rawText.trim());
  let matched = "'pair'";
  let rank = '';
  let where = 'TRUE';

  const reference = text === '' ? undefined : referenceOf(text);
  if (reference) {
    const at = param(reference, '::bytea');
    matched = `CASE WHEN p.pool_ref = ${at} THEN 'pool' ELSE 'token' END`;
    rank = `CASE WHEN p.pool_ref = ${at} THEN 0 ELSE 1 END`;
    where = `(p.pool_ref = ${at} OR bt.address = ${at} OR qt.address = ${at})`;
  } else if (text !== '') {
    const [first = '', second] = text.split(/[\s/-]+/).filter(Boolean);
    if (second === undefined) {
      const lower = param(first.toLowerCase());
      const prefix = param(`${literal(first)}%`);
      const inside = param(`%${literal(first)}%`);
      rank = `CASE WHEN lower(bt.symbol) = ${lower} THEN 0 WHEN bt.symbol ILIKE ${prefix} THEN 1
        WHEN lower(qt.symbol) = ${lower} OR qt.symbol ILIKE ${prefix} THEN 2 ELSE 3 END`;
      where = `(bt.symbol ILIKE ${inside} OR qt.symbol ILIKE ${prefix})`;
    } else {
      where = `(bt.symbol ILIKE ${param(`${literal(first)}%`)} AND qt.symbol ILIKE ${param(`${literal(second)}%`)})`;
    }
  }
  return {
    text: `SELECT ${CARD_COLUMNS}, ${WINDOW_COLUMNS},
  hw.volume_usd::text AS hour_volume_usd, extract(epoch FROM hw.as_of)::bigint AS hour_as_of, ${matched} AS matched
FROM market.pool_cards c ${CARD_JOINS}
  LEFT JOIN market.pool_windows w ON w.pool_id = c.pool_id AND w.timeframe = '1d'
  LEFT JOIN market.pool_windows hw ON hw.pool_id = c.pool_id AND hw.timeframe = '1h'
WHERE ${where} AND ${SHOWABLE}
ORDER BY ${rank && `${rank}, `}c.tvl_usd DESC NULLS LAST, c.pool_id
LIMIT ${param(limit)}`,
    values,
  };
}
