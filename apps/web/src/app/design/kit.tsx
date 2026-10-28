'use client';

import { ArrowUpRight, Columns3, SlidersHorizontal } from 'lucide-react';
import { type ReactNode, useState } from 'react';
import { ApiError } from '@/api';
import { LogoMark } from '@/components/identity/logo-mark';
import { PoolCell } from '@/components/identity/pool-cell';
import { DataValue } from '@/components/states/data-value';
import { EmptyState } from '@/components/states/empty-state';
import { ErrorState } from '@/components/states/error-state';
import { Roll } from '@/components/states/roll';
import { StateScreen } from '@/components/states/state-screen';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Kbd } from '@/components/ui/kbd';
import { Panel, PanelBody, PanelHeader, PanelLabel, PanelTitle } from '@/components/ui/panel';
import { Segmented } from '@/components/ui/segmented';
import { Skeleton } from '@/components/ui/skeleton';
import { StatusPill } from '@/components/ui/status-pill';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Tag } from '@/components/ui/tag';
import { notices } from '@/components/ui/toast';
import { Tooltip } from '@/components/ui/tooltip';
import { cn } from '@/lib/cn';
import { formatAge, formatApr, formatChange, formatPrice, formatUsd, shortAddress } from '@/lib/format';

const SURFACES = [
  ['canvas', 'bg-canvas'],
  ['app', 'bg-app'],
  ['panel', 'bg-panel'],
  ['surface', 'bg-surface'],
  ['well', 'bg-well'],
  ['raised', 'bg-raised'],
  ['status-bar', 'bg-status-bar'],
] as const;

const SIGNALS = [
  ['accent', 'bg-accent', 'Brand, the one committing action'],
  ['pos', 'bg-pos', 'State: in range, live, connected'],
  ['neg', 'bg-neg', 'State: out of range, error'],
  ['bull', 'bg-bull', 'Direction: rising candle, gain'],
  ['bear', 'bg-bear', 'Direction: falling candle, loss'],
] as const;

const TEXTS = [
  ['white', 'text-white'],
  ['fg-strong', 'text-fg-strong'],
  ['fg', 'text-fg'],
  ['fg-soft', 'text-fg-soft'],
  ['fg-dim', 'text-fg-dim'],
  ['fg-muted', 'text-fg-muted'],
  ['fg-label', 'text-fg-label'],
  ['fg-faint', 'text-fg-faint'],
] as const;

// Sample rows for the pool cell. They are examples of the component, not pools.
const SAMPLE_ROWS = [
  {
    key: 'a',
    base: 'ETH',
    quote: 'USDC',
    chain: 'eip155:8453',
    protocol: 'uniswap',
    version: 'v3',
    fee: '0.05%',
    price: '2431.07',
    change: '4.21',
    tvl: '18400000',
    apr: '12.44',
  },
  {
    key: 'b',
    base: 'SOL',
    quote: 'USDC',
    chain: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp',
    protocol: 'meteora',
    version: 'dlmm',
    fee: '0.10%',
    price: '142.38',
    change: '-0.87',
    tvl: '34500',
    apr: '48.1',
  },
  {
    key: 'c',
    base: 'HYPE',
    quote: 'USDT',
    chain: 'eip155:999',
    protocol: 'ramses',
    version: 'v3',
    fee: '0.30%',
    price: '0.0004812',
    change: '0',
    tvl: '812',
    apr: '3.0',
  },
] as const;

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <Panel>
      <PanelHeader>
        <PanelTitle>{title}</PanelTitle>
      </PanelHeader>
      <PanelBody>{children}</PanelBody>
    </Panel>
  );
}

export function DesignKit() {
  const [tab, setTab] = useState('all');
  const [timeframe, setTimeframe] = useState<'1h' | '24h' | '7d'>('24h');
  const [mode, setMode] = useState<'price' | 'mc'>('price');
  // Display only: the kit moves a sample figure, which is not an amount of money.
  const [price, setPrice] = useState(2431.07);

  return (
    <main className="mx-auto flex max-w-7xl flex-col gap-4 p-4">
      <header className="flex items-center gap-3 py-2">
        <LogoMark />
        <h1 className="text-title">Design kit</h1>
        <Tag>Sample content</Tag>
        <p className="text-fg-muted">The components of DESIGN.md. Nothing on this page is data.</p>
      </header>

      <div className="grid gap-4 lg:grid-cols-3">
        <Section title="Surfaces">
          <div className="grid grid-cols-2 gap-2">
            {SURFACES.map(([name, fill]) => (
              <div
                key={name}
                className={cn('flex h-12 items-end rounded-control p-2 inset-ring inset-ring-edge', fill)}
              >
                <span className="num text-fg-soft text-meta">{name}</span>
              </div>
            ))}
          </div>
        </Section>

        <Section title="Signal">
          {SIGNALS.map(([name, fill, use]) => (
            <div key={name} className="flex items-center gap-3">
              <span className={cn('size-7 shrink-0 rounded-control', fill)} />
              <span className="num w-14 text-white">{name}</span>
              <span className="text-fg-muted">{use}</span>
            </div>
          ))}
        </Section>

        <Section title="Text">
          {TEXTS.map(([name, colour]) => (
            <div key={name} className="flex items-baseline justify-between gap-3">
              <span className={cn('font-medium', colour)}>Liquidity terminal 2,431.07</span>
              <span className="num text-fg-label text-meta">{name}</span>
            </div>
          ))}
        </Section>

        <Section title="Buttons">
          <div className="flex flex-wrap items-center gap-2">
            <Button>Deposit</Button>
            <Button variant="commit">Deploy position</Button>
            <Button variant="quiet" size="sm">
              Claim
            </Button>
            <Button variant="ghost">
              Details <ArrowUpRight aria-hidden />
            </Button>
            <Tooltip content="Columns">
              <Button variant="icon" size="icon" aria-label="Columns">
                <Columns3 aria-hidden />
              </Button>
            </Tooltip>
            <Button variant="icon" size="icon" aria-label="Filters">
              <SlidersHorizontal aria-hidden />
            </Button>
          </div>
          <Button size="full">Full-width primary</Button>
          <div className="flex items-center gap-2">
            <Button disabled>Deposit</Button>
            <span className="text-fg-muted text-meta">Disabled, with the reason beside it</span>
          </div>
        </Section>

        <Section title="Toasts">
          <div className="flex flex-wrap gap-2">
            <Button variant="quiet" onClick={() => notices.copied()}>
              Copied
            </Button>
            <Button variant="quiet" onClick={() => notices.copyFailed()}>
              Copy failed
            </Button>
            <Button
              variant="quiet"
              onClick={() => notices.filtersCleared(3, () => notices.show({ kind: 'info', title: 'Filters restored' }))}
            >
              With a step
            </Button>
            <Button
              variant="quiet"
              onClick={() =>
                notices.show({ kind: 'pending', title: 'Sending transaction', detail: 'DRADR / WETH', id: 'sample-tx' })
              }
            >
              Pending
            </Button>
            <Button
              variant="quiet"
              onClick={() =>
                notices.show({
                  kind: 'success',
                  title: 'Transaction confirmed',
                  detail: '0x7a4e…3f2c',
                  id: 'sample-tx',
                })
              }
            >
              Success
            </Button>
            <Button
              variant="quiet"
              onClick={() => notices.show({ kind: 'warning', title: 'Position out of range', detail: 'SHA / WETH' })}
            >
              Warning
            </Button>
            <Button variant="quiet" onClick={() => notices.connectionLost()}>
              Connection lost
            </Button>
            <Button variant="quiet" onClick={() => notices.connectionBack()}>
              Back online
            </Button>
          </div>
          <p className="text-fg-muted text-meta">
            One dense line: the icon of the case, what happened, the thing it happened to in mono, a step and a cross.
            The transaction and position toasts are samples: nothing raises them yet.
          </p>
        </Section>

        <Section title="Tags and status">
          <div className="flex flex-wrap items-center gap-2">
            <Tag>V3</Tag>
            <Tag>DLMM</Tag>
            <Tag>Dynamic</Tag>
            <Tag tone="pos">New</Tag>
            <Tag tone="bull">+4.21%</Tag>
            <Tag tone="bear">-0.87%</Tag>
            <Tag tone="neg">Blocked</Tag>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <StatusPill tone="pos">In range</StatusPill>
            <StatusPill tone="neg">Out of range</StatusPill>
            <StatusPill tone="pos" live>
              Live
            </StatusPill>
            <StatusPill>Confirming</StatusPill>
          </div>
          <div className="flex items-center gap-2 text-fg-muted">
            Keyboard hint <Kbd>/</Kbd> <Kbd>Ctrl</Kbd> <Kbd>K</Kbd>
          </div>
        </Section>

        <Section title="Controls">
          <Tabs value={tab} onValueChange={setTab}>
            <div className="h-10 border-line border-b">
              <TabsList aria-label="Sample tabs">
                {['All', 'Top', 'Trending', 'New'].map((label) => (
                  <TabsTrigger key={label} value={label.toLowerCase()}>
                    {label}
                  </TabsTrigger>
                ))}
              </TabsList>
            </div>
          </Tabs>
          <div className="flex flex-wrap items-center gap-3">
            <Segmented
              aria-label="Timeframe"
              value={timeframe}
              onValueChange={setTimeframe}
              options={[
                { value: '1h', label: '1h' },
                { value: '24h', label: '24h' },
                { value: '7d', label: '7d' },
              ]}
            />
            <Segmented
              aria-label="Mode"
              tone="mode"
              value={mode}
              onValueChange={setMode}
              options={[
                { value: 'price', label: 'Price' },
                { value: 'mc', label: 'MC' },
              ]}
            />
          </div>
          <div className="flex flex-col gap-1.5">
            <PanelLabel>Min price</PanelLabel>
            <Input placeholder="0.00" inputMode="decimal" />
          </div>
          <div className="flex flex-col gap-1.5">
            <Input aria-invalid defaultValue="12x" aria-describedby="kit-invalid" />
            <span id="kit-invalid" className="text-meta text-neg">
              Enter an amount in digits.
            </span>
          </div>
        </Section>
      </div>

      <Panel>
        <PanelHeader>
          <PanelTitle>Pool cell, numbers and formats</PanelTitle>
          <Tag>Sample rows</Tag>
        </PanelHeader>
        <div className="overflow-x-auto">
          <div className="min-w-180">
            <div className="flex h-8.5 items-center gap-4.5 border-line border-b px-3 font-medium text-fg-label text-head">
              <span className="flex-1">Pool</span>
              <span className="w-28 text-right">Price</span>
              <span className="w-24 text-right">TVL</span>
              <span className="w-24 text-right">Fee APR</span>
              <span className="w-23" />
            </div>
            {SAMPLE_ROWS.map((row) => (
              <div
                key={row.key}
                className="group flex h-13 items-center gap-4.5 border-line-soft border-b px-3 transition-colors duration-200 ease-ui hover:bg-surface"
              >
                <div className="min-w-0 flex-1">
                  <PoolCell
                    base={{ symbol: row.base, logo: null, address: null }}
                    quote={{ symbol: row.quote, logo: null, address: null }}
                    poolKey={{ kind: 'id', value: `kit-${row.key}` }}
                    chain={row.chain}
                    protocol={row.protocol}
                    version={row.version}
                    fee={row.fee}
                    tags={row.key === 'b' ? <Tag tone="pos">New</Tag> : null}
                  />
                </div>
                <div className="num flex w-28 flex-col items-end">
                  <span className="text-fg-strong text-num">{formatPrice(row.price)}</span>
                  <span
                    className={cn(
                      'text-meta',
                      row.change.startsWith('-') ? 'text-bear' : row.change === '0' ? 'text-fg-label' : 'text-bull',
                    )}
                  >
                    {formatChange(row.change)}
                  </span>
                </div>
                <span className="num w-24 text-right text-fg-strong text-num">{formatUsd(row.tvl)}</span>
                <span className="num w-24 text-right text-fg-label text-num">{formatApr(row.apr)}</span>
                <span className="flex w-23 justify-end">
                  <Button>Deposit</Button>
                </span>
              </div>
            ))}
          </div>
        </div>
      </Panel>

      <div className="grid gap-4 lg:grid-cols-3">
        <Section title="Data states">
          {[
            [
              'Fresh',
              <DataValue key="f" state="fresh">
                $1.2M
              </DataValue>,
            ],
            [
              'Stale',
              <DataValue key="s" state="stale" age={formatAge(120)}>
                $1.2M
              </DataValue>,
            ],
            ['Unavailable', <DataValue key="u" state="unavailable" reason="The provider did not answer." />],
            [
              'Provisional',
              <DataValue key="p" state="provisional" source="DEX Screener">
                $1.2M
              </DataValue>,
            ],
            ['Disputed', <DataValue key="d" state="disputed" values={['$1.2M (pool)', '$1.4M (DEX Screener)']} />],
          ].map(([label, value]) => (
            <div key={String(label)} className="flex items-center justify-between gap-3">
              <span className="text-fg-muted">{label}</span>
              {value}
            </div>
          ))}
          <div className="flex items-center justify-between gap-3">
            <span className="text-fg-muted">Loading</span>
            <Skeleton className="h-3.5 w-16" />
          </div>
          <div className="flex items-center justify-between gap-3">
            <span className="text-fg-muted">Address</span>
            <span className="num text-fg-strong">{shortAddress('0x7a4e000000000000000000000000000000003f2c')}</span>
          </div>
        </Section>

        <Section title="Live value">
          <div className="flex items-center justify-between gap-3">
            <PanelLabel>Price</PanelLabel>
            <span className="num font-medium text-white">
              <Roll text={`$${price.toLocaleString('en-US', { minimumFractionDigits: 2 })}`} amount={String(price)} />
            </span>
          </div>
          <div className="flex gap-2">
            <Button variant="quiet" onClick={() => setPrice((value) => Math.round((value + 3.17) * 100) / 100)}>
              Move up
            </Button>
            <Button variant="quiet" onClick={() => setPrice((value) => Math.round((value - 3.17) * 100) / 100)}>
              Move down
            </Button>
          </div>
          <p className="text-fg-muted text-meta">
            Only the digits that changed roll: up when the figure rose, down when it fell.
          </p>
        </Section>

        <Panel>
          <PanelHeader>
            <PanelTitle>Empty and error</PanelTitle>
          </PanelHeader>
          <EmptyState>No active liquidity positions.</EmptyState>
          <ErrorState
            title="The pool list could not be loaded"
            error={new ApiError('rate-limited', { status: 429, retryAfterSeconds: 30 })}
            onRetry={() => notices.show({ kind: 'info', title: 'Try again pressed' })}
          />
        </Panel>

        <Panel>
          <PanelHeader>
            <PanelTitle>State screen, a page that failed</PanelTitle>
          </PanelHeader>
          <StateScreen
            code="500"
            title="Something went wrong on our side"
            actions={
              <>
                <Button size="lg" onClick={() => notices.show({ kind: 'info', title: 'Try again pressed' })}>
                  Try again
                </Button>
                <Button variant="quiet" size="lg">
                  Back to Discover
                </Button>
              </>
            }
          >
            Something went wrong on our side. Your funds and positions are not affected. Try again in a moment.
          </StateScreen>
        </Panel>
      </div>
    </main>
  );
}
