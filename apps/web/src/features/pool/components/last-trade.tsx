'use client';

import type { PoolDetail, PoolPathIdentity } from '@invictus/schemas';
import { cn } from '@/lib/cn';
import { formatAge, formatPrice, shortAddress } from '@/lib/format';
import { unitsText } from '@/lib/units';
import { useNow } from '../hooks/use-now';
import type { PoolLive } from '../model/live';

type LastTradeProps = {
  /** Opens the full reading upwards, where there is no room under it. */
  up: boolean;
  identity: PoolPathIdentity;
  /** The state that holds the trade. */
  live: PoolLive;
  trade: PoolLive['swaps'][number];
  pool: Pick<PoolDetail['pool'], 'base' | 'quote'>;
};

/** Base units in full, without the trailing zeros of the token's decimals. */
const amountOf = (units: string, token: { decimals: number; symbol: string }) =>
  `${unitsText(units, token.decimals)
    .replace(/(\.\d*?)0+$/, '$1')
    .replace(/\.$/, '')} ${token.symbol}`;

/**
 * The latest swap of the pool, where the chart has no bar to show it in: its side, the price it was executed at in the
 * pool's own quote token, and its age by the time of its block. It is a past trade, so nothing in it acts, moves or
 * takes the colours of the market. Focus or a pointer shows it in full.
 */
export function LastTrade({ up, identity, live, trade, pool: { base, quote } }: LastTradeProps) {
  const now = useNow(identity, live, live.asOf);
  const unit = `${quote.symbol}/${base.symbol}`;
  const side = trade.side === 'buy' ? 'Buy' : 'Sell';
  const sold = amountOf(trade.base, base);
  const paid = amountOf(trade.quote, quote);
  const amounts = trade.side === 'buy' ? `${paid} → ${sold}` : `${sold} → ${paid}`;
  const time = `${new Date(trade.time * 1000).toISOString().slice(0, 19).replace('T', ' ')} UTC`;
  const transaction = shortAddress(trade.txHash);
  const heading = <span className="text-fg-dim text-meta">Last trade · {formatAge(now - trade.time)} ago</span>;
  return (
    <button
      type="button"
      aria-label={`Last trade: ${side} at ${trade.price} ${unit}, ${amounts}, ${time}, transaction ${transaction}`}
      className="group/trade pointer-events-auto relative flex max-w-full cursor-default flex-col items-center gap-1 rounded-control px-3 py-2 outline-none"
    >
      {heading}
      <span className="num text-fg">
        {side} {formatPrice(trade.price) ?? trade.price} {unit}
      </span>
      <span
        className={cn(
          'pointer-events-none invisible absolute left-1/2 z-10 flex w-max max-w-80 -translate-x-1/2 flex-col gap-1 wrap-anywhere rounded-control bg-panel p-2 outline-ring group-focus-visible/trade:outline-2 group-hover/trade:visible group-focus/trade:visible',
          up ? 'bottom-1' : 'top-0',
        )}
      >
        {heading}
        <span className="num flex flex-col text-fg-soft text-meta">
          <span>
            {side} {trade.price} {unit}
          </span>
          <span>{amounts}</span>
          <span>{time}</span>
          <span>{transaction}</span>
        </span>
      </span>
    </button>
  );
}
