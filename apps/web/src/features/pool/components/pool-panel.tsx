'use client';

import type { Measured, PoolDetail, PoolPathIdentity } from '@invictus/schemas';
import { Check, ChevronDown, Copy, ExternalLink, Plus } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import type { LiveStatus } from '@/api';
import { Logo } from '@/components/identity/logo';
import { PoolCell } from '@/components/identity/pool-cell';
import { chainOf, explorerOf, quickLinksOf } from '@/components/identity/registry';
import { Change } from '@/components/states/change';
import { MeasuredValue } from '@/components/states/measured-value';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { StatusPill } from '@/components/ui/status-pill';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Tooltip } from '@/components/ui/tooltip';
import { SubjectAlerts } from '@/features/alerts';
import { useCopied, useLastTab } from '@/hooks';
import { cn } from '@/lib/cn';
import { copyText } from '@/lib/copy';
import { formatApr, formatFee, formatPrice, formatUsd, shortAddress } from '@/lib/format';
import { logoSrc } from '@/lib/logos';
import { hasValue, isExact, shownNumber, shownValue } from '@/lib/measured';
import { poolRoute } from '@/lib/routes';
import { usePreferences } from '@/providers/preferences';
import { usePoolStats } from '../hooks/use-pool';
import { poolKeyOf } from '../model/listed';
import { isStale, type PoolLive } from '../model/live';
import { invertDecimal } from '../model/prices';
import { CreatePool } from './create-trigger';
import { MetricsTab, TokenTab } from './pool-trading';
import { SplitBar, StatGroup, StatRow } from './stat-row';

const usdPrice = (value: string) => {
  const text = formatPrice(value);
  return text === null ? null : `$${text}`;
};
/** A token amount in short form, `375.9T` or `407.6K`: the compact form of a dollar figure, without its sign. */
const amount = (value: string) => formatUsd(value)?.replace('$', '') ?? null;

/** How the live stream stands, in a word and a dot: a figure that stopped moving is never shown as current. */
function LiveBadge({ status, onReconnect }: { status: LiveStatus; onReconnect: () => void }) {
  if (status === 'live')
    return (
      <StatusPill tone="pos" live>
        Live
      </StatusPill>
    );
  if (status === 'disconnected')
    return (
      <button type="button" onClick={onReconnect} className="rounded-pill">
        <StatusPill tone="neg">Offline · Reconnect</StatusPill>
      </button>
    );
  return <StatusPill tone="caution">Connecting</StatusPill>;
}

type PoolPanelProps = {
  identity: PoolPathIdentity;
  detail: PoolDetail;
  live: PoolLive | null;
  status: LiveStatus;
  onReconnect: () => void;
};

/** A short address with a button that copies it in full and, when the chain has one, a link to its explorer. */
function Address({ address, what, href }: { address: string; what: string; href: string | undefined }) {
  const { copied, run } = useCopied(() => copyText(address, what === 'the pool' ? 'Pool ID' : 'Address'));
  const icon =
    'inline-flex size-6 items-center justify-center rounded-tag text-fg-soft transition-colors duration-200 ease-ui hover:bg-fill-2 hover:text-white';
  return (
    <span className="num flex items-center gap-0.5 text-fg-soft">
      <span className="mr-1">{shortAddress(address)}</span>
      <Tooltip content={copied ? 'Copied' : `Copy the address of ${what}`}>
        <button
          type="button"
          aria-label={copied ? 'Copied' : `Copy the address of ${what}`}
          onClick={() => void run()}
          className={icon}
        >
          {copied ? <Check aria-hidden className="size-3.5 text-pos" /> : <Copy aria-hidden className="size-3.5" />}
        </button>
      </Tooltip>
      {href ? (
        <Tooltip content="Open in the explorer">
          <a
            href={href}
            target="_blank"
            rel="noopener noreferrer"
            aria-label={`Open ${what} in the explorer`}
            className={icon}
          >
            <ExternalLink aria-hidden className="size-3.5" />
          </a>
        </Tooltip>
      ) : null}
    </span>
  );
}

/** A token's share of the liquidity: its logo, amount, worth in US dollars and part of the whole. */
function Reserve({
  symbol,
  logo,
  amount: held,
  worth,
  share,
  asOf,
}: {
  symbol: string;
  logo: string | null;
  amount: PoolDetail['reserves']['base'];
  worth: number | null;
  share: number | null;
  asOf: number;
}) {
  return (
    <div className="flex items-center gap-3 px-4 py-2">
      <Logo name={symbol} src={logo} size={22} />
      <div className="flex min-w-0 flex-1 flex-col">
        <span className="num truncate text-white">
          <MeasuredValue value={held} format={amount} asOf={asOf} />
        </span>
        <span className="truncate text-fg-dim text-meta">{symbol}</span>
      </div>
      <div className="num flex flex-col items-end text-meta">
        <span className="text-fg-soft">{worth === null ? '—' : (formatUsd(worth.toFixed(2)) ?? '—')}</span>
        <span className="text-fg-dim">{share === null ? '—' : `${Math.round(share * 100)}%`}</span>
      </div>
    </div>
  );
}

const POOL_TABS = ['overview', 'token', 'metrics'] as const;
type Tab = (typeof POOL_TABS)[number];

/**
 * The left card of the workstation: which pool this
 * is and its price as it moves, then Overview (the pool, its liquidity, volume and yield), Token (the base token and
 * how each window traded) and Metrics (active liquidity, providers, fee). Every figure is in the state it arrived in;
 * a missing one is a dash with its reason, and a tab whose figures failed says so with a retry.
 */
export function PoolPanel({ identity, detail, live, status, onReconnect }: PoolPanelProps) {
  const [tab, setTab] = useLastTab<Tab>('pool-info', POOL_TABS, 'overview');
  // The other pools of the token open in place of the tabs, as wide as the card above them.
  const [others, setOthers] = useState(false);
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <PoolHeader
        detail={detail}
        status={status}
        onReconnect={onReconnect}
        expanded={others}
        onExpand={() => setOthers((open) => !open)}
      />
      {others ? (
        <SiblingList detail={detail} onClose={() => setOthers(false)} />
      ) : (
        <Tabs value={tab} onValueChange={(next) => setTab(next as Tab)} className="flex min-h-0 flex-1 flex-col">
          <div className="h-11 shrink-0 border-line border-b px-4">
            <TabsList aria-label="Pool">
              <TabsTrigger value="overview">Overview</TabsTrigger>
              <TabsTrigger value="token">Token</TabsTrigger>
              <TabsTrigger value="metrics">Metrics</TabsTrigger>
            </TabsList>
          </div>
          <div className="scroll-quiet min-h-0 flex-1 overflow-y-auto overscroll-contain">
            <TabsContent value={tab}>
              <PoolSection identity={identity} detail={detail} live={live} status={status} section={tab} />
            </TabsContent>
          </div>
        </Tabs>
      )}
      {/* The one way to start a pool of this token, at the foot of the card as the trade card has its button. */}
      <footer className="flex shrink-0 items-center gap-2 border-line border-t p-4">
        <SubjectAlerts
          type="pool"
          id={poolKeyOf(identity)}
          name={`${detail.pool.base.symbol} / ${detail.pool.quote.symbol}`}
        />
        <CreatePool
          detail={detail}
          trigger={(triggerProps) => (
            <Button variant="commit" size="full" {...triggerProps}>
              <Plus aria-hidden />
              Create pool
            </Button>
          )}
        />
      </footer>
    </div>
  );
}

/**
 * The other pools of the base token on this chain, deepest first, in place of the tabs: each drawn as the card above
 * it, and as wide. Escape closes it, as the card's arrow does.
 */
function SiblingList({ detail, onClose }: { detail: PoolDetail; onClose: () => void }) {
  const { pool, siblings } = detail;
  useEffect(() => {
    const leave = (event: KeyboardEvent) => event.key === 'Escape' && onClose();
    window.addEventListener('keydown', leave);
    return () => window.removeEventListener('keydown', leave);
  }, [onClose]);
  return (
    <section aria-label={`Pools of ${pool.base.symbol}`} className="content-enter flex min-h-0 flex-1 flex-col">
      <div className="flex h-11 shrink-0 items-center border-line border-b pr-10 pl-4">
        <span className="truncate text-fg-soft text-meta">
          {siblings.length === 0
            ? `${pool.base.symbol} trades in this pool only`
            : `Pools of ${pool.base.symbol} on ${chainOf(pool.identity.chain)?.name ?? 'this chain'}, deepest first`}
        </span>
      </div>
      <ul className="scroll-quiet flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto overscroll-contain px-3 py-3">
        <li>
          <PoolOption pool={pool} current />
        </li>
        {siblings.map((sibling) => (
          <li key={sibling.identity.poolKey.value}>
            <Link
              href={poolRoute(sibling.identity)}
              className="block rounded-frame outline-none transition-colors duration-200 ease-ui hover:bg-fill-1 focus-visible:ring-2 focus-visible:ring-ring"
            >
              <PoolOption pool={sibling} />
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}

/**
 * The pool identity and live state, shared by the desktop card and the mobile page header. The card is one control
 *: pressed anywhere but its own buttons, it opens the other pools of the base token on this chain,
 * in place of the tabs under it on the desktop (`onExpand`), or as a menu as wide as the card on a phone.
 */
export function PoolHeader({
  detail,
  status,
  onReconnect,
  expanded = false,
  onExpand,
}: Pick<PoolPanelProps, 'detail' | 'status' | 'onReconnect'> & { expanded?: boolean; onExpand?: () => void }) {
  const { pool, siblings } = detail;
  const fee = shownValue(pool.feePercent);
  const toggle = (
    <button
      type="button"
      aria-label={`Other pools of ${pool.base.symbol}`}
      aria-expanded={onExpand ? expanded : undefined}
      onClick={onExpand}
      className="absolute inset-0 z-10 rounded-frame outline-none focus-visible:ring-2 focus-visible:ring-ring"
    />
  );
  const card = (
    <div
      className={cn(
        'group relative flex flex-col gap-3 rounded-frame border px-2.5 py-2.5 transition-colors duration-200 ease-ui hover:border-line-hover hover:bg-fill-1',
        expanded ? 'border-line-hover bg-fill-1' : 'border-line',
      )}
    >
      {onExpand ? toggle : <DropdownMenuTrigger asChild>{toggle}</DropdownMenuTrigger>}
      {/* The pair's line leaves room for the corner; the fee line under it runs the card's whole width. */}
      <div className="relative">
        <div className="min-w-0 [&>div>div>div:first-child]:pr-24">
          <PoolCell
            base={{ symbol: pool.base.symbol, logo: logoSrc(pool.base.logo), address: pool.base.address }}
            quote={{ symbol: pool.quote.symbol, logo: logoSrc(pool.quote.logo), address: pool.quote.address }}
            chain={pool.identity.chain}
            protocol={pool.identity.protocol}
            version={pool.identity.variant}
            poolKey={pool.identity.poolKey}
            fee={(fee === null ? null : formatFee(fee)) ?? 'Fee unknown'}
            spacing={
              pool.spacing
                ? {
                    label: pool.spacing.kind === 'bin-step' ? 'Bin step' : 'Tick spacing',
                    value: pool.spacing.value,
                  }
                : null
            }
            launchpad={pool.launchpad}
            hook={pool.hook?.address ?? null}
          />
        </div>
        {/* The stream's state, then the way to the other pools at the corner. */}
        <div className="absolute top-0 right-0 flex h-5 items-center gap-2">
          <span className="relative z-20">
            <LiveBadge status={status} onReconnect={onReconnect} />
          </span>
          <span className="flex items-center gap-1 text-fg-dim text-meta group-hover:text-fg-soft">
            {siblings.length === 0 ? null : `+${siblings.length}`}
            <ChevronDown
              aria-hidden
              className={cn('size-3.5 transition-transform duration-200 ease-ui', expanded && 'rotate-180')}
            />
          </span>
        </div>
      </div>
      {/* The figures the Discover list leads with, as the list shows them for every pool of the token. */}
      <span className="grid grid-cols-4 gap-2">
        <OptionFigure label="TVL" value={figure(pool.tvlUsd, formatUsd)} />
        <OptionFigure label="Vol 24h" value={figure(pool.volumeUsd, formatUsd)} />
        <OptionFigure label="APR" value={figure(pool.feeAprPercent, formatApr)} />
        <OptionFigure label="MCap" value={figure(pool.marketCapUsd, formatUsd)} />
      </span>
    </div>
  );
  if (onExpand) return <header className="shrink-0 px-3 pt-3 pb-2">{card}</header>;
  return (
    <header className="shrink-0 px-3 pt-3 pb-2">
      <DropdownMenu>
        {card}
        <DropdownMenuContent align="start" className="w-(--radix-dropdown-menu-trigger-width)">
          <DropdownMenuLabel>
            {siblings.length === 0
              ? `${pool.base.symbol} trades in this pool only`
              : `Pools of ${pool.base.symbol} on ${chainOf(pool.identity.chain)?.name ?? 'this chain'}, deepest first`}
          </DropdownMenuLabel>
          <div className="flex flex-col gap-1">
            <PoolOption pool={pool} current />
            {siblings.map((sibling) => (
              <DropdownMenuItem key={sibling.identity.poolKey.value} asChild className="h-auto">
                <Link href={poolRoute(sibling.identity)}>
                  <PoolOption pool={sibling} />
                </Link>
              </DropdownMenuItem>
            ))}
          </div>
        </DropdownMenuContent>
      </DropdownMenu>
    </header>
  );
}

/** An amount at a price, for a share drawn on screen; null when either is not known. */
const worthOf = (amount: Measured<string>, price: Measured<string>) => {
  const [units, usd] = [shownNumber(amount), shownNumber(price)];
  return units === null || usd === null ? null : units * usd;
};

/** A measured figure as text, or null when it is not known. */
const figure = (value: Measured<string>, format: (text: string) => string | null) => {
  const known = shownValue(value);
  return known === null ? null : format(known);
};

/** One figure under a pool in the header and its menu: a small caption over its value. */
function OptionFigure({ label, value }: { label: string; value: string | null }) {
  return (
    <span className="flex min-w-0 flex-col">
      <span className="text-caps text-fg-dim uppercase">{label}</span>
      <span className="num truncate font-medium text-meta text-white">{value ?? '—'}</span>
    </span>
  );
}

/**
 * One pool of the base token in the menu of the header, drawn as the header's own card: the pair
 * with its protocol, fee and tick spacing or bin step, the price and the day's change, then the figures the Discover
 * list leads with. The pool open now is marked and is not a link.
 */
function PoolOption({ pool, current }: { pool: PoolDetail['pool']; current?: boolean }) {
  const fee = shownValue(pool.feePercent);
  const change = shownValue(pool.priceChangePercent);
  return (
    <span
      className={cn(
        'flex w-full min-w-0 flex-col gap-3 rounded-frame border px-2.5 py-2.5',
        current ? 'border-line-hover bg-fill-1' : 'border-line',
      )}
    >
      <span className="flex min-w-0 items-start justify-between gap-2">
        <span className="min-w-0 flex-1">
          <PoolCell
            plain
            base={{ symbol: pool.base.symbol, logo: logoSrc(pool.base.logo), address: pool.base.address }}
            quote={{ symbol: pool.quote.symbol, logo: logoSrc(pool.quote.logo), address: pool.quote.address }}
            chain={pool.identity.chain}
            protocol={pool.identity.protocol}
            version={pool.identity.variant}
            poolKey={pool.identity.poolKey}
            fee={(fee === null ? null : formatFee(fee)) ?? 'Fee unknown'}
            spacing={
              pool.spacing
                ? { label: pool.spacing.kind === 'bin-step' ? 'Bin step' : 'Tick spacing', value: pool.spacing.value }
                : null
            }
            launchpad={pool.launchpad}
            hook={pool.hook?.address ?? null}
          />
        </span>
        {/* As the header's own corner: what this one is, and how its price moved in a day. */}
        <span className="num flex shrink-0 flex-col items-end gap-2 text-meta">
          {current ? <span className="font-sans text-caps text-fg-dim uppercase">This pool</span> : null}
          {change === null ? <span className="text-fg-dim">—</span> : <Change percent={change} />}
        </span>
      </span>
      <span className="grid grid-cols-4 gap-2">
        <OptionFigure label="TVL" value={figure(pool.tvlUsd, formatUsd)} />
        <OptionFigure label="Vol 24h" value={figure(pool.volumeUsd, formatUsd)} />
        <OptionFigure label="APR" value={figure(pool.feeAprPercent, formatApr)} />
        <OptionFigure label="MCap" value={figure(pool.marketCapUsd, formatUsd)} />
      </span>
    </span>
  );
}

export function PoolSection({
  identity,
  detail,
  live,
  status,
  section,
}: Omit<PoolPanelProps, 'onReconnect'> & { section: Tab }) {
  return section === 'overview' ? (
    <Overview detail={detail} live={live} status={status} />
  ) : (
    <TradingSection identity={identity} detail={detail} section={section} />
  );
}

function TradingSection({
  identity,
  detail,
  section,
}: Pick<PoolPanelProps, 'identity' | 'detail'> & { section: 'token' | 'metrics' }) {
  const stats = usePoolStats(identity);
  return section === 'token' ? (
    <TokenTab detail={detail} stats={stats} />
  ) : (
    <MetricsTab detail={detail} stats={stats} />
  );
}

function Overview({ detail, live, status }: Pick<PoolPanelProps, 'detail' | 'live' | 'status'>) {
  const { pool } = detail;
  const { explorers } = usePreferences();
  const asOf = live?.asOf ?? detail.asOf;
  // While the stream is down, a price it last sent more than a minute ago is shown as stale, with its age.
  const old = live !== null && status !== 'live' && isStale(live.asOf, Math.floor(Date.now() / 1000), 30);
  const aged = <T extends PoolDetail['poolPrice']>(value: T) =>
    old && isExact(value) ? { status: 'stale' as const, value: value.value, observedAt: value.observedAt } : value;
  const price = aged(live?.price ?? detail.poolPrice);
  const priceUsd = aged(live?.priceUsd ?? pool.priceUsd);
  const inverse = hasValue(price) ? invertDecimal(price.value) : null;

  const chain = chainOf(pool.identity.chain);
  const explorer = chain ? explorerOf(chain.id, explorers[chain.id]) : undefined;
  // The worth of each side, for its share of the liquidity: display figures, never sent anywhere.
  const baseWorth = worthOf(detail.reserves.base, priceUsd);
  const quoteWorth = worthOf(detail.reserves.quote, detail.quotePriceUsd);
  const whole = baseWorth !== null && quoteWorth !== null ? baseWorth + quoteWorth : null;
  const baseShare = whole !== null && whole > 0 && baseWorth !== null ? baseWorth / whole : null;

  return (
    <div className="flex flex-col pb-3">
      <div className="flex flex-col gap-1 px-4 pt-4">
        <span className="text-fg-dim text-meta">
          Price, {pool.base.symbol} in {pool.quote.symbol}
        </span>
        <span className="num truncate font-semibold text-title text-white">
          <MeasuredValue value={price} format={formatPrice} asOf={asOf} />
        </span>
        <span className="num flex items-center gap-2 text-meta">
          <MeasuredValue value={priceUsd} format={usdPrice} asOf={asOf} />
          {isExact(pool.priceChangePercent) ? <Change percent={pool.priceChangePercent.value} /> : null}
          <span className="text-fg-dim">24h</span>
        </span>
        {inverse !== null && formatPrice(inverse) !== null ? (
          <span className="num text-fg-dim text-meta">
            1 {pool.quote.symbol} = {formatPrice(inverse)} {pool.base.symbol}
          </span>
        ) : null}
      </div>

      <StatGroup title="Reserves">
        <div className="flex flex-col py-1">
          <Reserve
            symbol={pool.base.symbol}
            logo={logoSrc(pool.base.logo)}
            amount={detail.reserves.base}
            worth={baseWorth}
            share={baseShare}
            asOf={detail.asOf}
          />
          <Reserve
            symbol={pool.quote.symbol}
            logo={logoSrc(pool.quote.logo)}
            amount={detail.reserves.quote}
            worth={quoteWorth}
            share={baseShare === null ? null : 1 - baseShare}
            asOf={detail.asOf}
          />
          {baseShare !== null ? (
            <div className="px-4 pt-2 pb-1">
              <SplitBar
                first={baseShare}
                label={`${Math.round(baseShare * 100)}% ${pool.base.symbol} and ${100 - Math.round(baseShare * 100)}% ${pool.quote.symbol}`}
                tones={['fill-mix-quote', 'fill-mix-base']}
              />
            </div>
          ) : null}
        </div>
      </StatGroup>
      <StatGroup title="Contracts">
        {/* A v4 pool is an id inside the pool manager, not a contract: it has no page of its own in an explorer. */}
        <StatRow label={pool.identity.poolKey.kind === 'id' ? 'Pool ID' : 'Pool'}>
          <Address
            address={pool.identity.poolKey.value}
            what="the pool"
            href={pool.identity.poolKey.kind === 'id' ? undefined : explorer?.contract(pool.identity.poolKey.value)}
          />
        </StatRow>
        {[pool.base, pool.quote].map((token) => (
          <StatRow key={token.symbol} label={token.symbol}>
            {token.address ? (
              <Address address={token.address} what={token.symbol} href={explorer?.token(token.address)} />
            ) : (
              <span className="text-fg-soft">Native</span>
            )}
          </StatRow>
        ))}
        {pool.hook ? (
          <StatRow label="Hook" hint="A contract the pool calls on every swap and deposit. Read it before you trust it">
            <Address address={pool.hook.address} what="the hook" href={explorer?.contract(pool.hook.address)} />
          </StatRow>
        ) : null}
      </StatGroup>
      <QuickLinks
        links={quickLinksOf(chain?.id, pool.identity.poolKey.value, pool.base.address)}
        pair={`${pool.base.symbol}/${pool.quote.symbol}`}
        chain={chain?.name ?? 'this chain'}
      />
    </div>
  );
}

/**
 * The terminals the pool can be opened in, at the foot of Overview: each its logo and name, the
 * same six on every pool. A site that does not serve the pool's chain stays in its place, dimmed, and says so.
 */
function QuickLinks({ links, pair, chain }: { links: ReturnType<typeof quickLinksOf>; pair: string; chain: string }) {
  const chip =
    'flex h-9 min-w-0 items-center gap-2 rounded-control bg-fill-1 px-2.5 text-fg-soft text-meta inset-ring inset-ring-line';
  return (
    <section aria-label="Quick links" className="flex flex-col gap-2 px-4 pt-4">
      <h3 className="font-medium text-fg-dim text-meta">Quick links</h3>
      <div className="grid grid-cols-2 gap-2">
        {links.map((link) =>
          link.href ? (
            <a
              key={link.id}
              href={link.href}
              target="_blank"
              rel="noopener noreferrer"
              aria-label={`Open ${pair} on ${link.name}, opens in a new tab`}
              className={cn(
                chip,
                'transition-colors duration-200 ease-ui hover:bg-fill-3 hover:text-white hover:inset-ring-line-hover',
              )}
            >
              <Logo name={link.name} src={link.logo} shape="square" size={16} />
              <span className="min-w-0 truncate font-medium">{link.name}</span>
            </a>
          ) : (
            <Tooltip key={link.id} content={`Not available on ${link.name} for this pool on ${chain}`}>
              <span aria-disabled="true" className={cn(chip, 'opacity-45')}>
                <Logo name={link.name} src={link.logo} shape="square" size={16} />
                <span className="min-w-0 truncate font-medium">{link.name}</span>
              </span>
            </Tooltip>
          ),
        )}
      </div>
    </section>
  );
}
