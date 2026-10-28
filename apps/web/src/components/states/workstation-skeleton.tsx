'use client';

import { ArrowDownUp, Clock, Plus } from 'lucide-react';
import type { ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { PANEL } from '@/components/ui/panel';
import { Skeleton } from '@/components/ui/skeleton';
import { MobileWorkstationPanels } from '@/features/pool/components/mobile-workstation-panels.tsx';
import { cn } from '@/lib/cn';
import { PoolPositionsSkeleton } from './positions-skeleton.tsx';

const FIGURES = ['TVL', 'Vol 24h', 'APR', 'MCap'];
const QUICK_LINKS = ['GMGN', 'Axiom', 'DexScreener', 'GeckoTerminal', 'DEXTools', 'Birdeye'];

/** A line of text of one size, its height kept by an invisible character and its ink a skeleton. */
function TextLine({ size, width }: { size: string; width: string }) {
  return (
    <span className={cn('relative block', size, width)}>
      <span className="invisible">—</span>
      <span className="absolute inset-x-0 inset-y-0.5 flex">
        <Skeleton className="size-full" />
      </span>
    </span>
  );
}

/** The pair's logos, as the pool cell draws them: two round logos, the second over the first. */
function PairLogos() {
  return (
    <div className="flex shrink-0">
      <Skeleton circle className="size-8" />
      <Skeleton circle className="-ml-3 size-8" />
    </div>
  );
}

/**
 * The pool card that heads the left panel and the phone page, as `PoolHeader` lays it out: the pair, the live state
 * and the way to its siblings at the corner, and the four figures under them.
 */
function PoolCardPlaceholder() {
  return (
    <header className="shrink-0 px-3 pt-3 pb-2">
      <div className="flex flex-col gap-3 rounded-frame border border-line px-2.5 py-2.5">
        <div className="flex items-start justify-between gap-2">
          <div className="flex min-w-0 items-center gap-3.5">
            <PairLogos />
            <div className="flex min-w-0 flex-col gap-1">
              <TextLine size="text-pair" width="w-24" />
              <span className="flex h-5 items-center">
                <Skeleton className="h-3 w-28" />
              </span>
            </div>
          </div>
          <div className="flex h-5 shrink-0 items-center gap-2">
            <Skeleton circle className="h-5 w-12" />
            <Skeleton className="h-3 w-7" />
          </div>
        </div>
        <span className="grid grid-cols-4 gap-2">
          {FIGURES.map((label) => (
            <span key={label} className="flex min-w-0 flex-col">
              <span className="text-caps text-fg-dim uppercase">{label}</span>
              <TextLine size="text-meta" width="w-10" />
            </span>
          ))}
        </span>
      </div>
    </header>
  );
}

/** A row of tabs as the panels draw theirs: the first one chosen, white and underlined. */
function SectionTabs({ labels, mobile = false, pool = false }: { labels: string[]; mobile?: boolean; pool?: boolean }) {
  return (
    <div
      className={cn(
        'flex shrink-0 items-stretch gap-6 overflow-hidden border-line border-b px-4 text-fg-soft',
        mobile ? 'h-14' : pool ? 'h-11' : 'h-12',
      )}
    >
      {labels.map((label, index) => (
        <span
          key={label}
          className={cn('relative flex shrink-0 items-center', index === 0 && 'font-medium text-white')}
        >
          {label}
          {index === 0 ? <span className="absolute inset-x-0 bottom-0 h-0.5 bg-white" /> : null}
        </span>
      ))}
    </div>
  );
}

/** A group of rows of the pool card, under its title, as `StatGroup` draws it. */
function GroupPlaceholder({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="flex flex-col">
      <h3 className="px-4 pt-4 pb-1 font-medium text-fg-dim text-meta">{title}</h3>
      {children}
    </div>
  );
}

/** Overview, the tab the left panel opens on: the price, the reserves, the contracts and the quick links. */
function OverviewPlaceholder() {
  return (
    <div className="flex min-h-0 flex-col overflow-hidden pb-3">
      <div className="flex flex-col gap-1 px-4 pt-4">
        <TextLine size="text-meta" width="w-28" />
        <TextLine size="text-title" width="w-28" />
        <TextLine size="text-meta" width="w-36" />
        <TextLine size="text-meta" width="w-28" />
      </div>
      <GroupPlaceholder title="Reserves">
        <div className="flex flex-col py-1">
          {['base', 'quote'].map((side) => (
            <div key={side} className="flex items-center gap-3 px-4 py-2">
              <Skeleton circle className="size-5.5" />
              <div className="flex min-w-0 flex-1 flex-col">
                <TextLine size="text-body" width="w-16" />
                <TextLine size="text-meta" width="w-10" />
              </div>
              <div className="flex flex-col items-end">
                <TextLine size="text-meta" width="w-12" />
                <TextLine size="text-meta" width="w-8" />
              </div>
            </div>
          ))}
          <div className="px-4 pt-2 pb-1">
            <Skeleton className="h-1.5 w-full" />
          </div>
        </div>
      </GroupPlaceholder>
      <GroupPlaceholder title="Contracts">
        <div className="flex flex-col divide-y divide-line-soft">
          {['pool', 'base', 'quote'].map((row) => (
            <div key={row} className="flex min-h-10 items-center justify-between gap-3 px-4 py-1.5">
              <Skeleton className="h-4 w-12" />
              <Skeleton className="h-4 w-32" />
            </div>
          ))}
        </div>
      </GroupPlaceholder>
      <div className="flex flex-col gap-2 px-4 pt-4">
        <h3 className="font-medium text-fg-dim text-meta">Quick links</h3>
        <div className="grid grid-cols-2 gap-2">
          {QUICK_LINKS.map((name) => (
            <span
              key={name}
              className="flex h-9 min-w-0 items-center gap-2 rounded-control bg-fill-1 px-2.5 text-fg-soft text-meta inset-ring inset-ring-line"
            >
              <Skeleton className="size-4" />
              <span className="min-w-0 truncate font-medium">{name}</span>
            </span>
          ))}
        </div>
      </div>
    </div>
  );
}

function ActivityPlaceholder() {
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <SectionTabs labels={['Positions', 'Orders', 'History']} />
      <div className="min-h-0 overflow-hidden">
        <PoolPositionsSkeleton />
      </div>
    </div>
  );
}

/** A field of the trade panel, as `AmountRow` lays it out: its head, then the figure, the token and the chips. */
function AmountPlaceholder() {
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex h-6 items-center justify-between">
        <Skeleton className="h-3 w-16" />
        <Skeleton className="h-3 w-20" />
      </div>
      <div className="flex flex-col gap-2 rounded-panel bg-well px-4 py-3 inset-ring inset-ring-line">
        <div className="flex h-9 items-center justify-between gap-3">
          <Skeleton className="h-6 w-20" />
          <Skeleton circle className="h-8 w-22" />
        </div>
        <div className="flex h-6 items-center justify-between">
          <Skeleton className="h-3 w-12" />
          <Skeleton className="h-5 w-36" />
        </div>
      </div>
    </div>
  );
}

/** Create position as it opens: Zap, the coin it pays with, then the range, its map, its edges and its shape. */
function TradePlaceholder() {
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <SectionTabs labels={['Create position', 'Swap', 'Limit']} />
      <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-hidden p-4">
        <div className="flex flex-col gap-4">
          <div className="flex h-10 gap-1 rounded-control bg-well p-1 inset-ring inset-ring-line">
            <Skeleton className="h-8 flex-1" />
            <span className="flex-1" />
          </div>
          <AmountPlaceholder />
        </div>
        <div className="flex flex-col gap-4 border-line-soft border-t pt-4">
          <div className="flex flex-col gap-2">
            <div className="flex h-4 items-center justify-between">
              <Skeleton className="h-3 w-20" />
              <Skeleton className="h-3 w-16" />
            </div>
            <Skeleton className="h-8.5 w-full" />
          </div>
          <div className="flex flex-col gap-1.5">
            <Skeleton className="h-21 w-full" />
            <div className="flex h-4 items-center justify-between">
              <Skeleton className="h-3 w-12" />
              <Skeleton className="h-3 w-20" />
              <Skeleton className="h-3 w-12" />
            </div>
          </div>
          <div className="flex flex-col gap-2">
            <div className="flex h-8.5 items-center justify-between">
              <Skeleton className="h-3 w-12" />
              <Skeleton className="h-7 w-36" />
            </div>
            <div className="flex gap-2">
              <Skeleton className="h-18 flex-1" />
              <Skeleton className="h-18 flex-1" />
            </div>
          </div>
          <div className="flex flex-col gap-2">
            <div className="flex h-6 items-center justify-between">
              <Skeleton className="h-3 w-12" />
              <Skeleton className="h-6 w-48" />
            </div>
            <Skeleton className="h-40 w-full" />
          </div>
        </div>
      </div>
      <div className="shrink-0 border-line border-t p-4">
        <Skeleton circle className="h-10 w-full" />
      </div>
    </div>
  );
}

/**
 * The workstation while it loads, slot for slot as it is drawn once loaded (owner, 2026-10-23: one to one with the
 * panels as they are now). The phone and the desktop layout are both in the page and the width picks one in CSS: a
 * loading page is drawn on the server, where the width is not known, so a choice made in script would show the phone
 * layout on a desktop until the page woke. The desktop panels keep the shares the resizable panels open with.
 */
export function WorkstationSkeleton({ chart }: { chart: ReactNode }) {
  return (
    <div aria-hidden inert className="flex min-h-0 flex-1 flex-col">
      <div data-mobile-workstation className="flex min-h-0 flex-1 flex-col lg:hidden">
        <PoolCardPlaceholder />
        <MobileWorkstationPanels chart={chart} tab="positions" onTabChange={() => {}}>
          <div className="p-3">
            <PoolPositionsSkeleton mobile />
          </div>
        </MobileWorkstationPanels>
        <div className="mobile-workstation-actions flex shrink-0 gap-2 border-line border-t bg-panel px-3 py-2">
          {/* The Swap and Limit pill, measured by its own halves. */}
          <div className="relative flex h-12 shrink-0 items-center">
            <span className="invisible flex h-full items-center gap-1.5 px-3.5 font-semibold text-num [&_svg]:size-4">
              <ArrowDownUp aria-hidden />
              <span data-mobile-action-label>Swap</span>
            </span>
            <span className="h-5 w-px" />
            <span className="invisible flex h-full items-center gap-1.5 px-3.5 font-semibold text-num [&_svg]:size-4">
              <Clock aria-hidden />
              <span data-mobile-action-label>Limit</span>
            </span>
            <Skeleton circle className="absolute inset-0" />
          </div>
          <Button variant="ghost" size="touchFull" className="relative flex-1">
            <Plus aria-hidden className="invisible" />
            <span className="invisible">Create</span>
            <Skeleton circle className="absolute inset-0" />
          </Button>
        </div>
      </div>
      <div className="hidden min-h-0 flex-1 p-4 lg:flex">
        <section className={cn(PANEL, 'flex min-h-0 min-w-0 grow-24 basis-0 flex-col overflow-hidden xl:grow-21')}>
          <PoolCardPlaceholder />
          <SectionTabs pool labels={['Overview', 'Token', 'Metrics']} />
          <OverviewPlaceholder />
          <div className="mt-auto shrink-0 border-line border-t p-4">
            <Skeleton circle className="h-10 w-full" />
          </div>
        </section>
        <span className="w-2 shrink-0" />
        <div className="flex min-h-0 min-w-0 grow-46 basis-0 flex-col xl:grow-52">
          <section className={cn(PANEL, 'flex min-h-0 grow-64 basis-0 flex-col overflow-hidden')}>{chart}</section>
          <span className="h-2 shrink-0" />
          <section className={cn(PANEL, 'flex min-h-0 grow-36 basis-0 flex-col overflow-hidden')}>
            <ActivityPlaceholder />
          </section>
        </div>
        <span className="w-2 shrink-0" />
        <section className={cn(PANEL, 'flex min-h-0 min-w-0 grow-30 basis-0 flex-col overflow-hidden xl:grow-27')}>
          <TradePlaceholder />
        </section>
      </div>
    </div>
  );
}
