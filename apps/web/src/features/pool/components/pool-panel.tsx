'use client';

import type { Measured, PoolDetail, PoolPathIdentity } from '@invictus/schemas';
import { ArrowDownWideNarrow, Check, ChevronDown, Copy, ExternalLink, Plus, RotateCw } from 'lucide-react';
import Link from 'next/link';
import { type ReactNode, type Ref, useRef, useState } from 'react';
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
import {
  formatAge,
  formatApr,
  formatFee,
  formatMoment,
  formatPrice,
  formatTokenAmount,
  formatUsd,
  formatUsdExact,
  shortAddress,
} from '@/lib/format';
import { logoSrc } from '@/lib/logos';
import { hasValue, isExact, shownValue } from '@/lib/measured';
import { poolRoute } from '@/lib/routes';
import { usePreferences } from '@/providers/preferences';
import { useNow } from '../hooks/use-now';
import { usePoolStats } from '../hooks/use-pool';
import { poolKeyOf } from '../model/listed';
import { isStale, type PoolLive } from '../model/live';
import { invertDecimal } from '../model/prices';
import { reserveOf, reserveSplit } from '../model/reserves';
import { CreatePool } from './create-trigger';
import { MetricsTab, TokenTab } from './pool-trading';
import { SplitBar, StatGroup, StatRow } from './stat-row';

const usdPrice = (value: string) => {
  const text = formatPrice(value);
  return text === null ? null : `$${text}`;
};

/** How the connection stands, in a word and a dot. It says nothing about how recent the figures are. */
function LiveBadge({ status, onReconnect }: { status: LiveStatus; onReconnect: () => void }) {
  const badge = useRef<HTMLSpanElement>(null);
  const offline = status === 'disconnected';
  const live = status === 'live';
  return (
    <div className="flex flex-1 flex-wrap items-center gap-x-1 @min-[31rem]/card:flex-none">
      <StatusPill
        ref={badge}
        role="status"
        aria-label="Connection"
        tabIndex={-1}
        tone={live ? 'pos' : offline ? 'neg' : 'caution'}
        className="gap-1 bg-transparent px-0"
      >
        {live ? 'Connected' : offline ? 'Offline' : 'Connecting'}
      </StatusPill>
      {offline ? (
        <Tooltip content="Reconnect">
          <button
            type="button"
            aria-label="Reconnect"
            onClick={() => {
              badge.current?.focus();
              onReconnect();
            }}
            className="inline-flex size-7 items-center justify-center rounded-control text-fg-soft transition-colors duration-150 ease-ui hover:bg-fill-4 hover:text-white"
          >
            <RotateCw aria-hidden className="size-3.5" />
          </button>
        </Tooltip>
      ) : null}
    </div>
  );
}

type PoolPanelProps = {
  identity: PoolPathIdentity;
  detail: PoolDetail;
  live: PoolLive | null;
  status: LiveStatus;
  onReconnect: () => void;
  collapse: ReactNode;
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

function compactWorth(worth: string) {
  const text = formatUsd(worth);
  return text === '$0.00' && /[1-9]/.test(worth) ? '<$0.01' : text;
}

type ReserveFigures = ReturnType<typeof reserveOf>;

function priceIssue(price: Measured<string>) {
  if (price.status === 'unavailable') return price.reason;
  if (price.status === 'stale') return `USD price stale · ${formatMoment(price.observedAt)}`;
  return isExact(price) ? 'Invalid USD price' : `USD price ${price.status}`;
}

function ReserveDetail({ token, amount, price, worth, worthAt }: ReserveFigures) {
  if (amount.status === 'unavailable') return amount.reason;
  if (amount.status === 'disputed') {
    return amount.values.map(({ value, source }) => (
      <span key={source}>
        <span className="num">{value}</span> {token.symbol} · {source}
      </span>
    ));
  }
  return (
    <>
      <span className="num text-white">
        {amount.value} {token.symbol}
      </span>
      <span>
        {amount.status === 'stale' ? 'Stale · ' : null}
        {formatMoment(amount.observedAt)}
      </span>
      {amount.status === 'provisional' ? <span>From {amount.source} only</span> : null}
      {worth !== null ? <span className="num">{formatUsdExact(worth)}</span> : null}
      {worthAt !== null && worthAt < amount.observedAt ? <span>USD · {formatMoment(worthAt)}</span> : null}
      {worth === null && (isExact(amount) || !isExact(price)) ? <span>{priceIssue(price)}</span> : null}
    </>
  );
}

function Reserve({ reserve, share, asOf }: { reserve: ReserveFigures; share: string | undefined; asOf: number }) {
  const { token, amount, price, worth, worthAt } = reserve;
  // The detail is not read again while the page stays connected, so a reading always says its age, exact or not. A
  // stale one says it itself. The worth says its own only when an older price makes it older than the amount beside it.
  const age = amount.status === 'unavailable' ? null : formatAge(asOf - amount.observedAt);
  const worthAge = worthAt === null ? null : formatAge(asOf - worthAt);
  const missingWorth = isExact(amount) && price.status === 'stale' ? 'Stale' : '—';
  return (
    <details className="group/reserve mx-3 rounded-control open:bg-fill-1">
      <summary className="flex cursor-pointer list-none items-center gap-2 rounded-control px-1 py-2 hover:bg-fill-2 focus-visible:outline-offset-0">
        <span aria-hidden>
          <Logo name={token.symbol} src={logoSrc(token.logo)} size={22} />
        </span>
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="num wrap-anywhere text-white [&>span]:flex-wrap [&>span]:whitespace-normal">
            <MeasuredValue
              value={amount}
              format={amount.status === 'disputed' ? (text) => text : formatTokenAmount}
              asOf={asOf}
            />
            {age !== null && amount.status !== 'stale' ? (
              <span className="ml-1.5 text-fg-dim text-meta">{age} ago</span>
            ) : null}
          </span>
          <span className="flex items-center gap-1 text-fg-dim text-meta">
            <bdi className="truncate">{token.symbol}</bdi>
            <ChevronDown aria-hidden className="size-3 shrink-0 group-open/reserve:rotate-180" />
          </span>
        </span>
        <span className="num flex max-w-[40%] flex-col items-end wrap-anywhere text-right text-meta">
          <span className="text-fg-soft">{worth === null ? missingWorth : compactWorth(worth)}</span>
          {worthAt !== null && amount.status !== 'unavailable' && worthAt < amount.observedAt && worthAge !== age ? (
            <span className="text-fg-dim">{worthAge} ago</span>
          ) : null}
          <span className="text-fg-dim">{share ?? '—'}</span>
        </span>
      </summary>
      <div className="flex flex-col gap-1 wrap-anywhere px-2 pt-1 pb-2 text-fg-soft text-meta">
        <ReserveDetail {...reserve} />
      </div>
    </details>
  );
}

const POOL_TABS = ['overview', 'token', 'metrics'] as const;
const TAB_HEIGHT = 'h-11 @max-[14.5rem]/pane:h-8';
type Tab = (typeof POOL_TABS)[number];

/**
 * The left card of the workstation: which pool this
 * is and its price as it moves, then Overview (the pool, its liquidity, volume and yield), Token (the base token and
 * how each window traded) and Metrics (active liquidity, providers, fee). Every figure is in the state it arrived in;
 * a missing one is a dash with its reason, and a tab whose figures failed says so with a retry.
 */
export function PoolPanel({ identity, detail, live, status, onReconnect, collapse }: PoolPanelProps) {
  const [tab, setTab] = useLastTab<Tab>('pool-info', POOL_TABS, 'overview');
  // The other pools of the token open in place of the tabs, as wide as the card above them.
  const [others, setOthers] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const { siblings } = detail;
  const close = () => {
    setOthers(false);
    trigger.current?.focus();
  };
  return (
    <Tabs
      value={tab}
      onValueChange={(next) => setTab(next as Tab)}
      onKeyDown={(event) => {
        if (others && event.key === 'Escape' && event.currentTarget.contains(event.target as Node)) close();
      }}
      className="@container-size/pane flex min-h-0 flex-1 flex-col"
    >
      <div className="scroll-quiet relative flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain [@container_pane_(height<32rem)]:block">
        <PoolHeader
          detail={detail}
          status={status}
          onReconnect={onReconnect}
          expanded={others}
          onExpand={others ? close : () => setOthers(true)}
          triggerRef={trigger}
        />
        <div className="flex min-h-11 shrink-0 items-center gap-2 border-line border-b px-3 @max-[15rem]/pane:px-2">
          {others ? (
            <SiblingOrder siblings={siblings} className="flex-1" />
          ) : (
            <TabsList
              aria-label="Pool"
              className="h-auto min-w-0 flex-1 flex-wrap gap-x-2 gap-y-0 @min-[16rem]/pane:gap-x-4 @min-[17rem]/pane:gap-x-6"
            >
              <TabsTrigger value="overview" className={TAB_HEIGHT}>
                Overview
              </TabsTrigger>
              <TabsTrigger value="token" className={TAB_HEIGHT}>
                Token
              </TabsTrigger>
              <TabsTrigger value="metrics" className={TAB_HEIGHT}>
                Metrics
              </TabsTrigger>
            </TabsList>
          )}
          {collapse}
        </div>
        {others ? (
          <SiblingList detail={detail} />
        ) : (
          <div className="scroll-quiet relative min-h-0 flex-1 overflow-y-auto">
            <TabsContent value={tab}>
              <PoolSection identity={identity} detail={detail} live={live} status={status} section={tab} />
            </TabsContent>
          </div>
        )}
      </div>
      {/* The one way to start a pool of this token, at the foot of the card as the trade card has its button. */}
      <footer className="grid shrink-0 grid-cols-[auto_minmax(0,1fr)] items-center gap-2 border-line border-t p-4 @max-[14rem]/pane:px-2">
        <SubjectAlerts
          type="pool"
          id={poolKeyOf(identity)}
          name={`${detail.pool.base.symbol} / ${detail.pool.quote.symbol}`}
        />
        <CreatePool
          detail={detail}
          trigger={(triggerProps) => (
            <Button variant="commit" size="full" className="@max-[14rem]/pane:px-1.5" {...triggerProps}>
              <Plus aria-hidden className="@max-[12rem]/pane:hidden" />
              Create pool
            </Button>
          )}
        />
      </footer>
    </Tabs>
  );
}

/**
 * The other pools of the base token on this chain, deepest first, in place of the tabs: each drawn as the card above
 * it, which stays the one place of the pool open now, and as wide. Escape closes it, as the card's arrow does.
 */
function SiblingList({ detail }: { detail: PoolDetail }) {
  const { pool, siblings } = detail;
  return (
    <section aria-label={`Pools of ${pool.base.symbol}`} className="flex min-h-0 flex-1 flex-col">
      <ul className="scroll-quiet flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto p-3 @max-[17rem]/pane:px-2">
        {siblings.map((sibling) => (
          <li key={poolRoute(sibling.identity)}>
            <Link
              href={poolRoute(sibling.identity)}
              className="block rounded-frame outline-none transition-colors duration-200 ease-ui hover:bg-fill-1 focus-visible:ring-2 focus-visible:ring-ring"
            >
              <PoolCard pool={sibling} />
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** What orders the other pools, as a sort mark over them, or that there are none. */
function SiblingOrder({ siblings, className }: Pick<PoolDetail, 'siblings'> & { className?: string }) {
  return (
    <span className={cn('flex min-w-0 items-center gap-1.5 py-1 text-fg-soft text-meta', className)}>
      {siblings.length ? (
        <>
          <ArrowDownWideNarrow aria-hidden className="size-3.5" />
          <span aria-hidden>TVL</span>
          <span className="sr-only">Most liquid first</span>
        </>
      ) : (
        'No other pools'
      )}
    </span>
  );
}

export function PoolHeader({
  detail,
  status,
  onReconnect,
  expanded = false,
  onExpand,
  triggerRef,
}: Pick<PoolPanelProps, 'detail' | 'status' | 'onReconnect'> & {
  expanded?: boolean;
  onExpand?: () => void;
  triggerRef?: Ref<HTMLButtonElement>;
}) {
  const { pool, siblings } = detail;
  const toggle = (
    <button
      type="button"
      ref={triggerRef}
      aria-label={`Other pools of ${pool.base.symbol}`}
      {...(onExpand && { 'aria-expanded': expanded, onClick: onExpand })}
      className="group/pools inline-flex min-h-7 min-w-7 shrink-0 items-center justify-center gap-1 rounded-control bg-fill-2 px-1.5 font-medium text-fg-soft text-meta transition-colors duration-150 ease-ui hover:bg-fill-4 hover:text-white aria-expanded:bg-fill-4 aria-expanded:text-white @max-[10rem]/card:gap-0.5 @max-[10rem]/card:px-1"
    >
      {siblings.length ? <span className="num">+{siblings.length}</span> : null}
      <ChevronDown
        aria-hidden
        className="size-3.5 group-aria-expanded/pools:rotate-180 motion-safe:transition-transform motion-safe:duration-150 motion-safe:ease-ui"
      />
    </button>
  );
  const card = (
    <PoolCard pool={pool} compact={!onExpand}>
      <div
        className={cn(
          'flex items-center gap-1',
          onExpand
            ? 'flex-wrap justify-between @min-[31rem]/card:shrink-0 @min-[31rem]/card:gap-2'
            : 'ml-auto shrink-0 font-sans',
        )}
      >
        <LiveBadge status={status} onReconnect={onReconnect} />
        {onExpand ? toggle : <DropdownMenuTrigger asChild>{toggle}</DropdownMenuTrigger>}
      </div>
    </PoolCard>
  );
  const layout = 'shrink-0 px-3 pt-3 pb-2 @max-[17rem]/pane:px-2 @max-[12rem]/pane:px-1.5';
  if (onExpand) return <header className={layout}>{card}</header>;
  return (
    <header className={layout}>
      <DropdownMenu>
        {card}
        <DropdownMenuContent align="end" collisionPadding={12} className="w-[calc(100vw-1.5rem)]">
          <DropdownMenuLabel>
            <SiblingOrder siblings={siblings} />
          </DropdownMenuLabel>
          <div className="flex flex-col gap-1">
            <PoolCard pool={pool} current />
            {siblings.map((sibling) => (
              <DropdownMenuItem key={poolRoute(sibling.identity)} asChild className="h-auto px-0">
                <Link href={poolRoute(sibling.identity)}>
                  <PoolCard pool={sibling} />
                </Link>
              </DropdownMenuItem>
            ))}
          </div>
        </DropdownMenuContent>
      </DropdownMenu>
    </header>
  );
}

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
      <span className="num wrap-anywhere font-medium text-meta text-white">{value ?? '—'}</span>
    </span>
  );
}

/** One pool as a card. `compact` puts its controls on the fee's line, so a phone keeps the height for the panels. */
function PoolCard({
  pool,
  current,
  compact = false,
  children,
}: {
  pool: PoolDetail['pool'];
  current?: boolean;
  compact?: boolean;
  children?: ReactNode;
}) {
  const fee = shownValue(pool.feePercent);
  const change = shownValue(pool.priceChangePercent);
  return (
    <div
      aria-current={current ? 'page' : undefined}
      className={cn(
        'group @container/card flex w-full min-w-0 flex-col gap-2 rounded-frame border p-2.5 transition-colors duration-200 ease-ui @max-[17rem]/pane:p-2 @max-[12rem]/pane:px-1.5',
        current
          ? 'border-line-hover bg-fill-1'
          : 'border-line has-aria-expanded:border-line-hover has-aria-expanded:bg-fill-1',
      )}
    >
      <div className="flex min-w-0 flex-col gap-2 @min-[31rem]/card:flex-row @min-[31rem]/card:items-start">
        <div className="min-w-0 flex-1">
          <PoolCell
            wrap
            plain={!children}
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
            tags={compact ? children : undefined}
          />
        </div>
        {compact
          ? null
          : (children ?? (
              <div className="flex flex-wrap items-center justify-between gap-1 text-fg-soft text-meta @min-[31rem]/card:flex-col @min-[31rem]/card:items-end">
                {current ? (
                  <Check aria-label="Current pool" className="size-3.5 text-white" />
                ) : (
                  <span className="num">{shortAddress(pool.identity.poolKey.value)}</span>
                )}
                {change === null ? <span className="text-fg-dim">—</span> : <Change percent={change} />}
              </div>
            ))}
      </div>
      <span className="grid grid-cols-2 justify-between gap-1 @min-[12rem]/card:grid-cols-[repeat(4,auto)] @min-[15rem]/card:grid-cols-4 @min-[15rem]/card:gap-2">
        <OptionFigure label="TVL" value={figure(pool.tvlUsd, formatUsd)} />
        <OptionFigure label="Vol 24h" value={figure(pool.volumeUsd, formatUsd)} />
        <OptionFigure label="APR" value={figure(pool.feeAprPercent, formatApr)} />
        <OptionFigure label="MCap" value={figure(pool.marketCapUsd, formatUsd)} />
      </span>
    </div>
  );
}

export function PoolSection({
  identity,
  detail,
  live,
  status,
  section,
}: Pick<PoolPanelProps, 'identity' | 'detail' | 'live' | 'status'> & { section: Tab }) {
  return section === 'overview' ? (
    <Overview identity={identity} detail={detail} live={live} status={status} />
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

function Overview({ identity, detail, live, status }: Pick<PoolPanelProps, 'identity' | 'detail' | 'live' | 'status'>) {
  const { pool } = detail;
  const { explorers } = usePreferences();
  const asOf = live?.asOf ?? detail.asOf;
  const now = useNow(identity, live, detail.asOf);
  // While the stream is down, a figure last sent more than a minute ago is shown as stale, with its age.
  const old = status !== 'live' && isStale(asOf, now, 30);
  const aged = <T extends PoolDetail['poolPrice']>(value: T) =>
    old && isExact(value) ? { status: 'stale' as const, value: value.value, observedAt: value.observedAt } : value;
  const price = aged(live?.price ?? detail.poolPrice);
  const priceUsd = aged(live?.priceUsd ?? pool.priceUsd);
  const inverse = hasValue(price) ? invertDecimal(price.value) : null;

  const chain = chainOf(pool.identity.chain);
  const explorer = chain ? explorerOf(chain.id, explorers[chain.id]) : undefined;
  const base = reserveOf(pool.base, detail.reserves.base, priceUsd);
  const quote = reserveOf(pool.quote, detail.reserves.quote, aged(detail.quotePriceUsd));
  const split = reserveSplit(base.worth, quote.worth);

  return (
    <div className="flex flex-col pb-3">
      <div className="flex flex-col gap-1 px-4 pt-4">
        <span className="flex flex-wrap items-baseline gap-x-1.5">
          <span className="sr-only">Price of {pool.base.symbol}</span>
          <span className="num min-w-0 truncate font-semibold text-title text-white">
            <MeasuredValue value={price} format={formatPrice} asOf={now} />
          </span>
          <bdi className="min-w-0 truncate text-fg-dim text-meta">{pool.quote.symbol}</bdi>
        </span>
        <span className="num flex items-center gap-2 text-meta">
          <MeasuredValue value={priceUsd} format={usdPrice} asOf={now} />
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
          <Reserve reserve={base} share={split?.base} asOf={now} />
          <Reserve reserve={quote} share={split?.quote} asOf={now} />
          {split ? (
            <div className="px-4 pt-2 pb-1">
              <SplitBar
                first={split.first}
                label={`${split.base} ${pool.base.symbol} and ${split.quote} ${pool.quote.symbol}`}
                tones={['fill-mix-quote', 'fill-mix-base']}
              />
            </div>
          ) : null}
        </div>
      </StatGroup>
      <StatGroup title="Contracts" quiet>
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
    <section aria-label="Quick links" className="px-4 pt-4">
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
