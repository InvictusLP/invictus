import { PORTFOLIO_PERIODS } from '@invictus/schemas';
import { ChevronDown } from 'lucide-react';
import type { CSSProperties, ReactNode } from 'react';
import { Logo } from '@/components/identity/logo';
import { chainOf } from '@/components/identity/registry';
import { Button } from '@/components/ui/button';
import { DotField } from '@/components/ui/dot-field';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { PANEL } from '@/components/ui/panel';
import { Tag } from '@/components/ui/tag';
import { Tooltip } from '@/components/ui/tooltip';
import { cn } from '@/lib/cn';
import { logoSrc } from '@/lib/logos';
import type { Period } from '../hooks/use-portfolio';

/** The first sizes of the panes of Wallets, in percent. The loading view has the same, so nothing moves when it ends. */
export const WALLET_ROWS = { top: 44, holdings: 56 };
export const WALLET_COLUMNS = { list: 62, actions: 38 };

/**
 * The head of a card of the portfolio: its name in white and, at the right, its control, as the cards of Rewards
 * have it (the portfolio as floating cards, after Rewards).
 */
export function CardHead({ title, count, children }: { title: string; count?: number; children?: ReactNode }) {
  return (
    <header className="flex h-14 shrink-0 items-center justify-between gap-4 px-5">
      <div className="flex min-w-0 items-center gap-2">
        <h2 className="truncate font-medium text-white">{title}</h2>
        {/* How many it holds, as a figure alone. */}
        {count === undefined ? null : <Tag>{count}</Tag>}
      </div>
      {children}
    </header>
  );
}

/** A card of the portfolio: the panel every page floats its parts on. */
export function Card({ className, children, label }: { className?: string; children: ReactNode; label?: string }) {
  return (
    <section aria-label={label} className={cn('relative flex min-w-0 flex-col overflow-hidden', PANEL, className)}>
      {children}
    </section>
  );
}

type FigureProps = {
  label: string;
  /** How many of what the label names, beside it. */
  count?: number;
  children: ReactNode;
  under?: ReactNode;
  aside?: ReactNode;
  className?: string;
};

/**
 * One figure as a small card: its name in plain words, the figure, and under it a count or a date when it has one.
 * Behind it a field of fine dots, strongest at its right edge and faint under the text, so no KPI card is plain
 *. Pointed at, the dots light up around the pointer and the card's hairline brightens over
 * 0.4s, the landing site's hover of a card.
 */
export function Figure({ label, count, children, under, aside, className }: FigureProps) {
  return (
    <div
      className={cn(
        'relative flex min-w-0 flex-col gap-1.5 overflow-hidden px-4 py-5 transition-shadow duration-400 ease-ui hover:inset-ring-line-hover md:px-5',
        PANEL,
        className,
      )}
    >
      <DotField pattern="kpi" className="inset-0" />
      {/* A control of the figure stands at the end of its name, and takes no height of the row: the figure stays
          level with the ones beside it, and on a narrow card the control never lies over the name. */}
      <div className="relative flex h-6 items-center justify-between gap-2">
        <dt className="flex min-w-0 items-center gap-2 text-fg-soft">
          <span className="truncate">{label}</span>
          {count === undefined ? null : <Tag>{count}</Tag>}
        </dt>
        {aside ? <div className="-my-2 shrink-0">{aside}</div> : null}
      </div>
      <dd className="relative text-title">{children}</dd>
      <dd className="num relative flex h-4.5 items-center gap-1.5 truncate text-fg-dim text-meta">{under}</dd>
    </div>
  );
}

/** A row of figures, each a small card, across the whole width. */
export function Figures({ columns, children }: { columns: string; children: ReactNode }) {
  return <dl className={cn('grid gap-4', columns)}>{children}</dl>;
}

const PERIOD_NAME: Record<Period, string> = { '7d': '7 days', '14d': '14 days', '30d': '30 days' };

/** The period of the figures: one choice from a menu in the sub bar, as the timeframe of the pool list is. */
export function PeriodMenu({ value, onChange }: { value: Period; onChange: (period: Period) => void }) {
  return (
    <DropdownMenu>
      <Tooltip content="Period">
        <DropdownMenuTrigger asChild>
          <Button variant="chip" size="lg" aria-label={`Period: ${PERIOD_NAME[value]}`}>
            <span className="num">{value.toUpperCase()}</span>
            {/* Turns to point up while its menu is open. */}
            <ChevronDown
              aria-hidden
              className="text-fg-soft transition-transform duration-250 ease-ui in-data-[state=open]:rotate-180"
            />
          </Button>
        </DropdownMenuTrigger>
      </Tooltip>
      <DropdownMenuContent align="end">
        <DropdownMenuRadioGroup value={value} onValueChange={(next) => onChange(next as Period)}>
          {PORTFOLIO_PERIODS.map((period) => (
            <DropdownMenuRadioItem key={period} value={period}>
              <span className="num flex-1">
                <span aria-hidden>{period.toUpperCase()}</span>
                <span className="sr-only">{PERIOD_NAME[period]}</span>
              </span>
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** A figure with a quieter line under it, right-aligned: the two lines of a table cell. */
export function TwoLines({ children, under }: { children: ReactNode; under: ReactNode }) {
  return (
    <span className="flex flex-col items-end gap-0.5">
      <span>{children}</span>
      <span className="num flex h-4.5 items-center whitespace-nowrap text-fg-dim text-meta">{under}</span>
    </span>
  );
}

type SubjectProps = {
  /** One logo for a token, two for a pair or a pool. */
  tokens: readonly { symbol: string; logo: string | null }[];
  /** The chains it is on, in CAIP-2 format. The first is drawn as a badge; the others are counted. */
  chains: readonly string[];
  title: ReactNode;
  under: ReactNode;
};

/**
 * What a row is about, drawn the same way whatever it is: the logos, the badge of its chain at their foot, a first
 * line in white and a quieter line under it. A token, a pair, a pool and a position are all read the same.
 */
export function Subject({ tokens, chains, title, under }: SubjectProps) {
  const chain = chainOf(chains[0] ?? '');
  return (
    <span className="flex min-w-0 items-center gap-3">
      <span className="relative flex shrink-0 items-center">
        {tokens.map((token, index) => (
          <span key={token.symbol} className={index === 0 ? 'flex' : '-ml-2.5 flex rounded-full ring-2 ring-panel'}>
            <Logo name={token.symbol} src={logoSrc(token.logo)} />
          </span>
        ))}
        {chain ? (
          <Tooltip content={chains.length > 1 ? `${chain.name} and ${chains.length - 1} more` : chain.name}>
            <span className="absolute -right-1 -bottom-1 flex rounded-tag ring-2 ring-panel">
              <Logo name={chain.name} src={chain.logo} shape="square" size={14} />
            </span>
          </Tooltip>
        ) : null}
      </span>
      <span className="flex min-w-0 flex-col gap-0.5">
        <span className="truncate font-semibold text-white">{title}</span>
        <span className="num flex h-4.5 items-center gap-1.5 truncate text-fg-dim text-meta">{under}</span>
      </span>
    </span>
  );
}

type RegionProps = {
  title: string;
  /** The control of the region, at the right of its head. */
  control?: ReactNode;
  /** The one figure the region leads with, when its rows do not already say it, and the few words that say what it is. */
  lead?: ReactNode;
  caption?: string;
  children: ReactNode;
};

/**
 * A region that stands beside others of the same kind, and reads the same as each of them: its name, the figure it
 * leads with when it has one, and its rows. Side by side on a wide screen, one under the other on a narrow one.
 */
export function Region({ title, control, lead, caption, children }: RegionProps) {
  return (
    <Card label={title}>
      <CardHead title={title}>{control}</CardHead>
      <div className="flex flex-1 flex-col gap-5 px-5 pt-1 pb-5">
        {lead === undefined ? null : (
          <div className="flex items-baseline gap-2.5">
            <span className="text-title">{lead}</span>
            <span className="truncate text-fg-dim text-meta">{caption}</span>
          </div>
        )}
        {children}
      </div>
    </Card>
  );
}

type MeterProps = {
  /** What stands before the name: a logo, or a dot in the colour of a state. */
  mark?: ReactNode;
  name: ReactNode;
  /** How many it is of, after the name. */
  count?: number;
  value: ReactNode;
  /** The share it is of the whole, as text. */
  share?: string | null;
  /** The bar under the row, when it is a share of something. */
  children?: ReactNode;
  /** A row that stands for nothing at the moment is still there, quietly. */
  quiet?: boolean;
};

/** One row of a region: a name with its figures, over a thin bar. Every region is made of these. */
export function Meter({ mark, name, count, value, share, children, quiet = false }: MeterProps) {
  return (
    <li className={cn('flex flex-col gap-2', quiet && 'opacity-45')}>
      <div className="flex h-5 items-center gap-2.5 text-meta">
        {mark}
        <span className="truncate text-fg">{name}</span>
        {count === undefined ? null : <span className="num text-fg-dim">{count}</span>}
        <span className="ml-auto">{value}</span>
        {share === undefined ? null : <span className="num w-12 text-right text-fg-dim">{share}</span>}
      </div>
      {children}
    </li>
  );
}

/** A share of a whole as a thin bar: the part lit, the rest a faint track. It grows in, and slides when it changes. */
export function ShareBar({ percent, fill = 'bg-fg-soft' }: { percent: number; fill?: string }) {
  return (
    <span aria-hidden className="relative block h-0.75 w-full overflow-hidden rounded-full bg-fill-3">
      <span
        className={cn('grow-w absolute inset-y-0 left-0 rounded-full', fill)}
        style={{ '--w': percent > 0 ? `${Math.max(percent, 1)}%` : '0%' } as CSSProperties}
      />
    </span>
  );
}

/** A result as a thin bar from the middle: a gain to the right, a loss to the left, by its part of the largest. */
export function ResultBar({ value, largest }: { value: number; largest: number }) {
  const width = largest === 0 ? 0 : Math.max((Math.abs(value) / largest) * 50, 0.8);
  return (
    <span aria-hidden className="relative block h-0.75 w-full overflow-hidden rounded-full bg-fill-3">
      {/* Anchored at the middle, so it grows outward from zero. */}
      <span
        className={cn('grow-w absolute inset-y-0 rounded-full', value < 0 ? 'right-1/2 bg-bear' : 'left-1/2 bg-bull')}
        style={{ '--w': `${width}%` } as CSSProperties}
      />
    </span>
  );
}
