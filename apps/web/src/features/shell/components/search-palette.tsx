'use client';

import type { SearchHit } from '@invictus/schemas';
import { ClipboardPaste } from 'lucide-react';
import type { Route } from 'next';
import { type ReactNode, useEffect, useState } from 'react';
import { errorCase } from '@/api';
import { PoolCell } from '@/components/identity/pool-cell';
import { MeasuredValue } from '@/components/states/measured-value';
import { Button } from '@/components/ui/button';
import {
  CommandDialog,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandRow,
} from '@/components/ui/command';
import { Kbd } from '@/components/ui/kbd';
import { Skeleton } from '@/components/ui/skeleton';
import { Tag } from '@/components/ui/tag';
import { notices } from '@/components/ui/toast';
import { Tooltip } from '@/components/ui/tooltip';
import { ZapButton } from '@/components/ui/zap-button';
import { useQuickZap } from '@/features/pool/hooks/use-quick-zap';
import { cn } from '@/lib/cn';
import { formatAge, formatAgePair, formatApr, formatFee, formatPrice, formatUsd } from '@/lib/format';
import { logoSrc } from '@/lib/logos';
import { hasValue, shownValue } from '@/lib/measured';
import type { ZapSize } from '@/lib/preference-values';
import { loadRecentPools, type RecentPool, rememberPoolView, saveRecentPools } from '@/lib/recent-pools';
import { poolRoute, zapRoute } from '@/lib/routes';
import { usePreferences } from '@/providers/preferences';
import { usePoolSearch } from '../hooks/use-pool-search';

const TAG_LABEL: Record<SearchHit['tags'][number], string> = { new: 'New', 'dynamic-fee': 'Dynamic', rwa: 'RWA' };
const SPACING_LABEL = { 'tick-spacing': 'Tick spacing', 'bin-step': 'Bin step' } as const;
const MATCHED_TOKEN = 'Token address';
const MATCHED_POOL = { address: 'Pool address', account: 'Pool address', id: 'Pool id' } as const;
const SKELETONS = ['a', 'b', 'c', 'd', 'e'];
/** The text a paste may put in the field, as a typed search may be. */
const LONGEST = 80;

const usdPrice = (value: string) => {
  const text = formatPrice(value);
  return text === null ? null : `$${text}`;
};
const rowId = (pool: Pick<SearchHit, 'identity'>) =>
  [pool.identity.chain, pool.identity.protocol, pool.identity.variant, pool.identity.poolKey.value].join('/');

/** The columns of figures, the same in the heading and in every row, so they stand under each other. */
const FIGURE = 'num w-14 shrink-0 text-right md:w-20';
// On a narrow screen only the first figure has room.
const FIGURES = `${FIGURE} hidden md:block`;
// Wide enough for the price of a small token, such as `$0.0000004012`.
const PRICE = 'num hidden w-28 shrink-0 text-right md:block';
// The zap at the end of a row, as in the pool list; it opens to the left to show its amount.
const ZAP = 'flex w-10 shrink-0 justify-end md:w-12';
// A large or ultra zap shows its amount at rest, in a column as wide as the pool list's (a setting).
const ZAP_WIDE = 'flex w-28 shrink-0 justify-end';

// As tall as its labels need. On a phone its parts stand closer, which leaves the pool more room.
const ROW = 'h-auto min-h-14 py-1.5 max-md:gap-2';

/** The pool cell of a row, display only: the row itself is the control. */
function Identity({ pool, badges }: { pool: RecentPool | SearchHit; badges?: ReactNode }) {
  const fee = shownValue(pool.feePercent);
  return (
    <span className="min-w-0 flex-1 [&>div]:flex-nowrap">
      <PoolCell
        plain
        // Labels that do not fit go under each other and the row grows, so none is cut.
        wrap
        base={{ symbol: pool.base.symbol, logo: logoSrc(pool.base.logo), address: pool.base.address }}
        quote={{ symbol: pool.quote.symbol, logo: logoSrc(pool.quote.logo), address: pool.quote.address }}
        chain={pool.identity.chain}
        protocol={pool.identity.protocol}
        version={pool.identity.variant}
        poolKey={pool.identity.poolKey}
        fee={(fee === null ? null : formatFee(fee)) ?? 'Fee unknown'}
        spacing={pool.spacing ? { label: SPACING_LABEL[pool.spacing.kind], value: pool.spacing.value } : null}
        launchpad={pool.launchpad}
        hook={pool.hook?.address ?? null}
        badges={badges}
      />
    </span>
  );
}

/** The headings of the figures every row has. */
const RECENT_HEAD = (
  <>
    <span className={PRICE}>Price</span>
    <span className={FIGURES}>MCap</span>
    <span className={FIGURES}>Age</span>
    <span className={FIGURE}>TVL</span>
  </>
);

/** How long a figure kept with a pool viewed earlier is shown as current; after that it is dimmed and says its age. */
const FRESH_S = 10 * 60;

/**
 * The figures that do not depend on a timeframe, in the order of the pool list: price, market cap, age, liquidity.
 * `aged` dims them when they were kept from an earlier view, with their age on hover.
 */
function Figures({
  pool,
  asOf,
  aged,
}: {
  pool: Pick<SearchHit, 'priceUsd' | 'marketCapUsd' | 'createdAt' | 'tokenCreatedAt' | 'tvlUsd'>;
  asOf: number;
  aged?: string;
}) {
  const tone = aged ? 'opacity-55' : '';
  return (
    <>
      {/* The price of the base token in US dollars, as in the pool list. */}
      <span className={cn(PRICE, tone)} title={aged}>
        <MeasuredValue value={pool.priceUsd} format={usdPrice} asOf={asOf} />
      </span>
      <span className={cn(FIGURES, tone)} title={aged}>
        <MeasuredValue value={pool.marketCapUsd} format={formatUsd} asOf={asOf} />
      </span>
      {/* As in the pool list: the age of the pool, and under it the age of its token. */}
      <span className={cn(FIGURES, 'md:flex md:flex-col md:items-end md:gap-0.5')}>
        <MeasuredValue
          value={pool.createdAt}
          format={(createdAt) => formatAgePair(Math.floor(Date.now() / 1000) - createdAt)}
          asOf={asOf}
        />
        <span className="text-fg-dim text-meta">
          {hasValue(pool.tokenCreatedAt) ? (
            <>
              <span className="sr-only">token </span>
              {formatAgePair(Math.floor(Date.now() / 1000) - pool.tokenCreatedAt.value)}
            </>
          ) : (
            '—'
          )}
        </span>
      </span>
      <span className={cn(FIGURE, tone)} title={aged}>
        <MeasuredValue value={pool.tvlUsd} format={formatUsd} asOf={asOf} />
      </span>
    </>
  );
}

/** The badges of a pool a search found: what the text matched, and its tags. */
function HitBadges({ pool }: { pool: SearchHit }) {
  return (
    <>
      {pool.matched === 'pair' ? null : (
        <Tag>{pool.matched === 'token' ? MATCHED_TOKEN : MATCHED_POOL[pool.identity.poolKey.kind]}</Tag>
      )}
      {pool.tags
        .filter((tag) => tag !== 'dynamic-fee')
        .map((tag) => (
          <Tag key={tag} tone={tag === 'new' ? 'pos' : 'neutral'}>
            {TAG_LABEL[tag]}
          </Tag>
        ))}
    </>
  );
}

type SearchPaletteProps = { open: boolean; onOpenChange: (open: boolean) => void; onGo: (href: Route) => void };

/** The zap at the end of a row: its own control, so a press, a hold or a key on it never chooses the row. */
function RowZap({
  href,
  amountUsd,
  onGo,
  onZap,
  size,
  hold,
}: {
  href: Route;
  amountUsd: number;
  onGo: (href: Route) => void;
  onZap: () => void;
  size: ZapSize;
  hold: boolean;
}) {
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: it only keeps the zap's own events from the row
    <span
      className={size === 'large' || size === 'ultra' ? ZAP_WIDE : ZAP}
      onClick={(event) => event.stopPropagation()}
      onPointerDown={(event) => event.stopPropagation()}
      onKeyDown={(event) => event.stopPropagation()}
    >
      <ZapButton href={href} amountUsd={amountUsd} onGo={onGo} onZap={onZap} size={size} hold={hold} />
    </span>
  );
}

/**
 * Search (DESIGN.md 7, Search): a field with a button that pastes, and under it at most ten pools as rows of the pool
 * list, each with the zap of the list. With nothing typed it opens with the ten pools viewed last, or, before any was
 * viewed, the largest pools. The API does the finding; the list is not filtered again here. Every state is a real one:
 * a search that is running, one that found nothing and one that failed each say so. Its code is loaded when it is first
 * opened, not with every page.
 */
export default function SearchPalette({ open, onOpenChange, onGo }: SearchPaletteProps) {
  const [text, setText] = useState('');
  const [recent, setRecent] = useState(loadRecentPools);
  useEffect(() => {
    if (open) setRecent(loadRecentPools());
  }, [open]);
  const { zapUsd, zapSize, zapHold } = usePreferences();
  const quickZap = useQuickZap();
  const typed = text.trim();
  const showRecent = typed === '' && recent.length > 0;
  // The pools viewed last are known here, so with nothing typed nothing is asked for while there are some.
  const search = usePoolSearch(text, open && !showRecent);
  const pools = search.data?.pools ?? [];
  const asOf = search.data?.asOf ?? 0;
  const now = Math.floor(Date.now() / 1000);
  // The rows on screen belong to the text that was sent, which lags the text in the field by a pause.
  const stale = search.waiting || search.isPlaceholderData;

  const keepRecent = (next: RecentPool[]) => {
    setRecent(next);
    saveRecentPools(next);
  };
  const go = (href: Route) => {
    // The next time it opens with the pools viewed last, not with the text of this one.
    setText('');
    setRecent(loadRecentPools());
    onGo(href);
  };
  // A zap closes the search first, then does what the zap is set to do.
  const zap = (pool: Parameters<typeof quickZap>[0]) => {
    setText('');
    onOpenChange(false);
    quickZap(pool);
  };
  const close = (next: boolean) => {
    if (!next) setText('');
    else setRecent(loadRecentPools());
    onOpenChange(next);
  };
  const paste = async () => {
    try {
      const pasted = (await navigator.clipboard.readText()).trim().slice(0, LONGEST);
      if (pasted) setText(pasted);
    } catch {
      notices.pasteFailed();
    }
  };

  const heading = (aside: ReactNode) => (
    <span className="flex items-center gap-2 md:gap-3">
      <span className="flex-1">Pool</span>
      {aside}
      <span className={zapSize === 'large' || zapSize === 'ultra' ? ZAP_WIDE : ZAP}>
        <span className="sr-only">Zap</span>
      </span>
    </span>
  );

  return (
    <CommandDialog open={open} onOpenChange={close} label="Search" shouldFilter={false} loop>
      <CommandInput
        value={text}
        onValueChange={setText}
        maxLength={LONGEST}
        placeholder="Pair, token or pool address"
        aside={
          <Tooltip content="Paste from the clipboard">
            <Button variant="chip" size="sm" onClick={() => void paste()}>
              <ClipboardPaste aria-hidden />
              Paste
            </Button>
          </Tooltip>
        }
      />
      <CommandList>
        {showRecent ? (
          <CommandGroup
            heading={
              <>
                <span className="mb-2 block text-fg-soft">Recent searches</span>
                {heading(RECENT_HEAD)}
              </>
            }
          >
            {recent.map((pool) => {
              const age = now - pool.viewedAt;
              return (
                <CommandItem
                  key={rowId(pool)}
                  value={`recent ${rowId(pool)}`}
                  size="row"
                  className={ROW}
                  onSelect={() => {
                    rememberPoolView(pool);
                    go(poolRoute(pool.identity));
                  }}
                >
                  <Identity pool={pool} />
                  <Figures
                    pool={pool}
                    asOf={pool.viewedAt}
                    {...(age > FRESH_S ? { aged: `As of ${formatAge(age)} ago` } : {})}
                  />
                  <RowZap
                    href={zapRoute(pool.identity, zapUsd)}
                    amountUsd={zapUsd}
                    onGo={() => zap(pool)}
                    onZap={() => rememberPoolView(pool)}
                    size={zapSize}
                    hold={zapHold}
                  />
                </CommandItem>
              );
            })}
          </CommandGroup>
        ) : search.tooShort ? (
          <CommandRow>Keep typing: a search needs two characters.</CommandRow>
        ) : search.isError ? (
          <CommandRow tone="neg">
            <span className="flex-1">
              The search could not be run: {errorCase(search.error).code} {errorCase(search.error).reason}
            </span>
            <Button variant="quiet" size="sm" onClick={() => void search.refetch()}>
              Retry
            </Button>
          </CommandRow>
        ) : search.isPending ? (
          <div aria-busy="true" className="flex flex-col gap-1 p-1">
            <span role="status" className="sr-only">
              Searching
            </span>
            {SKELETONS.map((row) => (
              <div key={row} className="flex h-14 items-center gap-3 px-2.5">
                <Skeleton circle className="size-8" />
                <Skeleton className="h-3.5 w-36" />
                <Skeleton className="ml-auto h-3.5 w-16" />
              </div>
            ))}
          </div>
        ) : pools.length === 0 ? (
          <CommandRow>
            No pool matches <span className="num text-white">{search.text}</span>. Try a token symbol, or paste an
            address.
          </CommandRow>
        ) : (
          <CommandGroup
            heading={heading(
              <>
                {RECENT_HEAD}
                <span className={FIGURES}>Vol 1h</span>
                <span className={FIGURES}>APR</span>
              </>,
            )}
          >
            {pools.map((pool) => (
              <CommandItem
                key={rowId(pool)}
                value={rowId(pool)}
                onSelect={() => {
                  rememberPoolView(pool);
                  go(poolRoute(pool.identity));
                }}
                size="row"
                className={ROW}
                // The rows of the text before are dimmed while the next answer is on its way.
                data-stale={stale}
              >
                <Identity pool={pool} badges={<HitBadges pool={pool} />} />
                <Figures pool={pool} asOf={asOf} />
                <span className={FIGURES}>
                  <MeasuredValue value={pool.volumeUsd} format={formatUsd} asOf={asOf} />
                </span>
                <span className={FIGURES}>
                  <MeasuredValue value={pool.feeAprPercent} format={formatApr} asOf={asOf} />
                </span>
                <RowZap
                  href={zapRoute(pool.identity, zapUsd)}
                  amountUsd={zapUsd}
                  onGo={() => zap(pool)}
                  onZap={() => rememberPoolView(pool)}
                  size={zapSize}
                  hold={zapHold}
                />
              </CommandItem>
            ))}
          </CommandGroup>
        )}
      </CommandList>
      <footer className="flex h-10 shrink-0 items-center justify-end gap-4 border-line border-t px-4 text-fg-soft text-meta md:justify-between">
        {/* The keys mean nothing on a touch screen, where the panel is closed by its own button. */}
        <span className="hidden items-center gap-3 md:flex">
          <span className="flex items-center gap-1.5">
            <Kbd>↑</Kbd>
            <Kbd>↓</Kbd>
            Move
          </span>
          <span className="flex items-center gap-1.5">
            <Kbd>↵</Kbd>
            Open
          </span>
        </span>
        <span className="flex items-center gap-4">
          {showRecent ? (
            <button
              type="button"
              onClick={() => {
                keepRecent([]);
                notices.recentCleared();
              }}
              className="rounded-tag transition-colors duration-200 ease-ui hover:text-white"
            >
              Clear all
            </button>
          ) : null}
          <span className="hidden items-center gap-1.5 md:flex">
            <Kbd>Esc</Kbd>
            Close
          </span>
          <button
            type="button"
            onClick={() => close(false)}
            className="flex h-10 items-center rounded-tag px-2 font-medium text-fg transition-colors duration-200 ease-ui hover:text-white md:hidden"
          >
            Close
          </button>
        </span>
      </footer>
    </CommandDialog>
  );
}
