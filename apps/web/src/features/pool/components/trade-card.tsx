'use client';

import type { PoolDetail, PoolPathIdentity } from '@invictus/schemas';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useLastTab } from '@/hooks';
import { cn } from '@/lib/cn';
import { LimitPanel, loadDeposit, loadLimit, loadSwap, SwapPanel, TradePanel } from './trade-forms';
import type { RangeDraft } from './trade-panel';

const TRADE_TABS = ['position', 'swap', 'limit'] as const;
type Tab = (typeof TRADE_TABS)[number];

type TradeCardProps = {
  identity: PoolPathIdentity;
  detail: PoolDetail;
  liquidityRevision: number | null;
  zapAmount: number | null;
  range: RangeDraft;
  onRange: (range: RangeDraft) => void;
};

/**
 * The right card of the workstation: "Create position", the deposit, "Swap", one token of the
 * pool for the other, and "Limit", a limit order of the base token at a price or a market cap. Its head names how the
 * pool places liquidity, which shapes the range a position takes: ticks, bins or full range. The deposit stays mounted
 * while Swap is shown, so what was typed is still there on return.
 */
export function TradeCard(props: TradeCardProps) {
  const [tab, setTab] = useLastTab<Tab>('pool-trade', TRADE_TABS, 'position');
  return (
    <Tabs value={tab} onValueChange={(next) => setTab(next as Tab)} className="flex min-h-0 flex-1 flex-col">
      <header className="flex h-12 shrink-0 items-stretch justify-between gap-3 border-line border-b px-4">
        <TabsList aria-label="Trade">
          <TabsTrigger value="position" onFocus={loadDeposit} onPointerEnter={loadDeposit}>
            Create position
          </TabsTrigger>
          <TabsTrigger value="swap" onFocus={loadSwap} onPointerEnter={loadSwap}>
            Swap
          </TabsTrigger>
          <TabsTrigger value="limit" onFocus={loadLimit} onPointerEnter={loadLimit}>
            Limit
          </TabsTrigger>
        </TabsList>
      </header>
      <TabsContent
        value="position"
        forceMount
        hidden={tab !== 'position'}
        className={cn('min-h-0 flex-1 flex-col', tab === 'position' ? 'flex' : 'hidden')}
      >
        <TradePanel {...props} />
      </TabsContent>
      <TabsContent value="swap" className="flex min-h-0 flex-1 flex-col">
        <SwapPanel identity={props.identity} detail={props.detail} />
      </TabsContent>
      <TabsContent value="limit" className="flex min-h-0 flex-1 flex-col">
        <LimitPanel identity={props.identity} detail={props.detail} />
      </TabsContent>
    </Tabs>
  );
}
