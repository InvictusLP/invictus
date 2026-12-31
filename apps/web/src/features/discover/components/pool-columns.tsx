import type { Measured, PoolSummary, PoolTimeframe } from '@invictus/schemas';
import { memo } from 'react';
import { PoolCell } from '@/components/identity/pool-cell';
import { useAnswerTime } from '@/components/states/answer-time';
import { MeasuredValue } from '@/components/states/measured-value';
import { columnHelper } from '@/components/table/data-table';
import { Tag } from '@/components/ui/tag';
import { Tooltip } from '@/components/ui/tooltip';
import { ZapButton } from '@/components/ui/zap-button';
import { formatApr, formatFee, formatMoment, formatPrice, formatUsd, formatUsdExact } from '@/lib/format';
import { logoSrc } from '@/lib/logos';
import { isExact, shownValue } from '@/lib/measured';
import type { ZapSize } from '@/lib/preference-values';
import { rememberPoolView } from '@/lib/recent-pools';
import { poolRoute, zapRoute } from '@/lib/routes';
import { useAge } from '../hooks/use-age';
import { MetricCell } from './metric-cell';
import { Sparkline } from './sparkline';

/**
 * A pool of the list, as it came in the answer. A pool that did not change between two answers is the same object,
 * so its row is not drawn again; the time of the answer is read from `AnswerTime` where an age is counted.
 */
export type PoolRow = PoolSummary;

const TAG_LABEL: Record<PoolSummary['tags'][number], string> = { new: 'New', 'dynamic-fee': 'Dynamic', rwa: 'RWA' };
// Where each label of a pool goes, the same for every protocol whatever order the API sent them in. A label about how
// the pool works sits on the second line, after the version. A label about the token or the pool's age sits on the
// first line, beside the pair. So the labels are shared between the two lines instead of running to the right.
const MECHANICS: PoolSummary['tags'] = ['dynamic-fee'];
const BADGES: PoolSummary['tags'] = ['rwa', 'new'];
const TAG_HINT: Record<PoolSummary['tags'][number], string> = {
  new: 'New pool',
  'dynamic-fee': 'Fee changes with volatility',
  rwa: 'Real-world asset',
};
const tagsOf = (tags: PoolSummary['tags'], kinds: PoolSummary['tags']) =>
  kinds
    .filter((tag) => tags.includes(tag))
    .map((tag) => (
      <Tooltip key={tag} content={TAG_HINT[tag]}>
        {/* Above the row's link area, so it can be pointed at. */}
        <Tag tone={tag === 'new' ? 'pos' : 'neutral'} className="relative z-20">
          {TAG_LABEL[tag]}
        </Tag>
      </Tooltip>
    ));

const SPACING_LABEL = { 'tick-spacing': 'Tick spacing', 'bin-step': 'Bin step' } as const;

const usdPrice = (value: string | number) => {
  const text = formatPrice(String(value));
  return text === null ? null : `$${text}`;
};
const usd = (value: string | number) => formatUsd(String(value));
const usdExact = (value: string | number) => formatUsdExact(String(value));
const apr = (percent: string | number) => formatApr(String(percent));
const aprExact = (percent: string | number) => `${percent}%`;
const noText = () => null;

const AGE_UNKNOWN = 'Pool age unknown';

/**
 * The age of the pool over the age of its token, each from its creation on chain to now. A creation that is not known
 * has no age: no other time of the pool stands in for it.
 */
function AgeCell({
  createdAt,
  tokenCreatedAt,
  timeframe,
}: Pick<PoolSummary, 'createdAt' | 'tokenCreatedAt'> & { timeframe: string }) {
  const asOf = useAnswerTime();
  const known = 'observedAt' in createdAt ? Math.max(asOf, createdAt.observedAt) : asOf;
  const tokenAt = shownValue(tokenCreatedAt);
  // Two sources that disagree have an age each.
  const [created, other] =
    createdAt.status === 'disputed' ? createdAt.values.map(({ value }) => value) : [shownValue(createdAt)];
  const age = useAge(created ?? null, known);
  const otherAge = useAge(other ?? null, known);
  const tokenAge = useAge(tokenAt, known);
  return (
    <MetricCell
      name="Pool created"
      value={createdAt.status === 'unavailable' ? { status: 'unavailable', reason: AGE_UNKNOWN } : createdAt}
      unknown={AGE_UNKNOWN}
      format={(at) => (at === other ? otherAge : age)}
      formatExact={(at) => formatMoment(Number(at))}
      underName="Token created"
      second={{ text: tokenAge, exact: tokenAt === null ? null : formatMoment(tokenAt) }}
      {...(createdAt.status === 'stale' ? { meaning: `Stale · ${formatMoment(createdAt.observedAt)}` } : {})}
      timeframe={timeframe}
      fixed
    />
  );
}

const helper = columnHelper<PoolRow>();

type UsdColumn = {
  id: string;
  header: string;
  name: string;
  meaning?: string;
  /** What the change under the figure is called: "Change over 1d". */
  changeName: string;
  read: (pool: PoolRow) => Measured<string>;
  readChange: (pool: PoolRow) => Measured<string>;
  format?: (value: string | number) => string | null;
};

/** A USD figure whose digits roll when it changes, with its change over the timeframe under it. */
const usdColumn = (timeframe: PoolTimeframe, column: UsdColumn) =>
  // An accessor, so the column can be sorted. The API sorts; the value is not compared here.
  helper.accessor(column.read, {
    id: column.id,
    header: column.header,
    cell: ({ row: { original: pool } }) => (
      <MetricCell
        name={column.name}
        {...(column.meaning ? { meaning: column.meaning } : {})}
        value={column.read(pool)}
        format={column.format ?? usd}
        formatExact={usdExact}
        underName={column.changeName}
        change={column.readChange(pool)}
        timeframe={timeframe}
        roll
      />
    ),
  });

/**
 * The columns of Discover for a timeframe and a Zap amount, in order: first what identifies
 * the pool, then the token (price, its trend beside it, market cap), the age, then the pool's own figures in the order
 * one causes the next (liquidity, volume, fees, APR), and the action beside the yield it acts on. Every metric has two
 * lines: its figure, and under it the change of that figure or a figure beside it.
 */
export const poolColumns = (
  timeframe: PoolTimeframe,
  zapUsd: number,
  zapSize: ZapSize,
  zapHold: boolean,
  onZap: (pool: PoolSummary) => void,
) => {
  const over = `${timeframe} change`;
  const against = `vs previous ${timeframe}`;
  return helper.columns([
    helper.display({
      id: 'pool',
      header: 'Pool',
      enableSorting: false,
      cell: ({ row: { original: pool } }) => (
        // Opening the pool keeps it, with the figures of this row, among those the search offers again. The cell
        // itself takes only what names the pool, so it is not drawn again while the figures move.
        <span className="contents" onClickCapture={() => rememberPoolView(pool)}>
          <PoolIdentity
            identity={pool.identity}
            base={pool.base}
            quote={pool.quote}
            feePercent={pool.feePercent}
            spacing={pool.spacing}
            launchpad={pool.launchpad}
            hook={pool.hook}
            tags={pool.tags}
          />
        </span>
      ),
    }),
    usdColumn(timeframe, {
      id: 'price',
      header: 'Price',
      name: 'Price',
      changeName: over,
      read: (pool) => pool.priceUsd,
      readChange: (pool) => pool.priceChangePercent,
      format: usdPrice,
    }),
    helper.display({
      id: 'trend',
      header: `Trend ${timeframe}`,
      enableSorting: false,
      cell: ({ row: { original: pool } }) =>
        isExact(pool.trend) ? (
          <Sparkline points={pool.trend.value} />
        ) : (
          <MeasuredValue value={pool.trend} format={noText} asOf={0} />
        ),
    }),
    usdColumn(timeframe, {
      id: 'marketCap',
      header: 'MCap',
      name: 'Market cap',
      meaning: 'Price × circulating supply',
      changeName: over,
      read: (pool) => pool.marketCapUsd,
      readChange: (pool) => pool.marketCapChangePercent,
    }),
    helper.accessor((pool) => pool.createdAt, {
      id: 'age',
      header: 'Age',
      cell: ({ row: { original: pool } }) => (
        <AgeCell createdAt={pool.createdAt} tokenCreatedAt={pool.tokenCreatedAt} timeframe={timeframe} />
      ),
    }),
    usdColumn(timeframe, {
      id: 'tvl',
      header: 'TVL',
      name: 'TVL',
      meaning: 'Liquidity in this pool',
      changeName: over,
      read: (pool) => pool.tvlUsd,
      readChange: (pool) => pool.tvlChangePercent,
    }),
    usdColumn(timeframe, {
      id: 'volume',
      header: `Vol ${timeframe}`,
      name: `Volume ${timeframe}`,
      changeName: against,
      read: (pool) => pool.volumeUsd,
      readChange: (pool) => pool.volumeChangePercent,
    }),
    usdColumn(timeframe, {
      id: 'fees',
      header: `Fees ${timeframe}`,
      name: `Fees ${timeframe}`,
      meaning: 'Paid to liquidity providers',
      changeName: against,
      read: (pool) => pool.feesUsd,
      readChange: (pool) => pool.feesChangePercent,
    }),
    helper.accessor((pool) => pool.feeAprPercent, {
      id: 'apr',
      header: 'APR',
      cell: ({ row: { original: pool } }) => (
        <MetricCell
          name="Fee APR"
          meaning={`Fees of the last ${timeframe} as a yearly rate. Not a promise.`}
          value={pool.feeAprPercent}
          format={apr}
          formatExact={aprExact}
          underName={over}
          change={pool.feeAprChangePercent}
          timeframe={timeframe}
          roll
        />
      ),
    }),
    helper.display({
      id: 'action',
      header: () => <span className="sr-only">Zap</span>,
      enableSorting: false,
      // It sits above the row's link area, so it is its own control. What a press does is the user's (`useQuickZap`):
      // with no amount set, it opens the pool with nothing filled in.
      cell: ({ row: { original: pool } }) => (
        <ZapButton
          href={zapRoute(pool.identity, zapUsd)}
          amountUsd={zapUsd}
          size={zapSize}
          hold={zapHold}
          onGo={() => onZap(pool)}
          onZap={() => rememberPoolView(pool)}
        />
      ),
    }),
  ]);
};

type PoolIdentityProps = Pick<
  PoolSummary,
  'identity' | 'base' | 'quote' | 'feePercent' | 'spacing' | 'launchpad' | 'hook' | 'tags'
>;

/**
 * The pool cell of a row. Its parts are passed as they came in the answer: a part that did not change between two
 * answers is the same object, so the cell is not drawn again while only the figures of the row move.
 */
const PoolIdentity = memo(function PoolIdentity(pool: PoolIdentityProps) {
  const fee = shownValue(pool.feePercent);
  return (
    <PoolCell
      href={poolRoute(pool.identity)}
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
      tags={tagsOf(pool.tags, MECHANICS)}
      badges={tagsOf(pool.tags, BADGES)}
    />
  );
});

/**
 * What a header does not say by itself: a short name written out, or what stands on the second line. The arrows of a
 * header already say that it sorts.
 */
export const poolColumnHints = (timeframe: PoolTimeframe): Record<string, string> => ({
  trend: `Price over ${timeframe}`,
  marketCap: 'Market cap',
  age: 'Pool age, token age',
  tvl: 'Total value locked',
  apr: 'Fee APR',
});

/** The width and alignment of each column. From `lg` the width that is left is shared by the columns. */
export const POOL_COLUMN_CLASS: Record<string, string> = {
  pool: 'w-60 shrink-0 min-[360px]:w-63 md:w-60 lg:w-auto lg:min-w-74 lg:flex-1',
  price: 'w-28 shrink-0 justify-end lg:w-30',
  // Wide enough for the word "Unknown".
  age: 'w-26 shrink-0 justify-end',
  marketCap: 'w-26 shrink-0 justify-end',
  tvl: 'w-26 shrink-0 justify-end',
  volume: 'w-26 shrink-0 justify-end',
  fees: 'w-26 shrink-0 justify-end',
  apr: 'w-24 shrink-0 justify-end',
  trend: 'w-28 shrink-0 justify-end',
  // Wide enough for the button when it has opened.
  action: 'w-28 shrink-0 justify-end',
};

/**
 * The columns with an ultra zap: the zap is the column, its full width and height
 * with no edge, not a button sitting in a wider cell.
 */
export const POOL_COLUMN_CLASS_ULTRA: Record<string, string> = {
  ...POOL_COLUMN_CLASS,
  action: 'w-36 shrink-0 items-stretch justify-stretch p-0',
};
