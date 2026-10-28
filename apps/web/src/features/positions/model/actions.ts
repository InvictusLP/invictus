import type { ActionSpec } from '@/features/actions';
import type { OpenPosition, OperationKind } from '@/internal/schemas/private';
import { formatPrice, formatUsdCents } from '@/lib/format';
import { isExact } from '@/lib/measured';
import type { Preferences } from '@/lib/preference-values';

// The actions on open positions, one or many at once, each built from the user's settings (DESIGN.md 7, Settings
// dialog): what a close pays out in, the range a rebalance moves to, the amount an add starts at, and the slippage,
// time limit, speed, private route and fee limit every transaction is sent with. Pure, so the rules can be tested.

/** What changes on screen once an action went through. The demo signer moves no funds. */
export type Outcome =
  | { kind: 'claimed'; ids: string[] }
  | { kind: 'closed'; ids: string[] }
  | { kind: 'withdrawn'; id: string; percent: number }
  /** The new edges of each position, by id, fixed at the price it was rebalanced at. */
  | { kind: 'ranged'; ranges: Record<string, { low: number; high: number }> }
  | { kind: 'added'; id: string; cents: bigint };

type Settings = Pick<
  Preferences,
  | 'slippagePercent'
  | 'priceImpactPercent'
  | 'deadlineSeconds'
  | 'priority'
  | 'mevProtection'
  | 'maxGasUsd'
  | 'exitAsset'
  | 'zapRangeLow'
  | 'zapRangeHigh'
  | 'zapUsd'
  | 'zapAutoBalance'
  | 'autoWrapNative'
  | 'gasReserve'
>;

const cents = (value: string) => {
  const [whole = '0', part = ''] = value.replace('-', '').split('.');
  const amount = BigInt(whole) * 100n + BigInt(part.padEnd(2, '0').slice(0, 2));
  return value.startsWith('-') ? -amount : amount;
};
// To the cent: a preview is where the user checks the arithmetic.
const usd = (amount: bigint) =>
  formatUsdCents(
    `${amount < 0n ? '-' : ''}${(amount < 0n ? -amount : amount) / 100n}.${String((amount < 0n ? -amount : amount) % 100n).padStart(2, '0')}`,
  ) ?? '—';
const usdOf = (dollars: number) => usd(BigInt(Math.round(dollars * 100)));
/** A token amount to six significant digits. */
const tokens = (value: number) => value.toLocaleString('en-US', { maximumSignificantDigits: 6 });
const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`;
const worthOf = (position: OpenPosition) => (isExact(position.valueUsd) ? cents(position.valueUsd.value) : null);
const sumOf = (values: readonly bigint[]) => values.reduce((sum, value) => sum + value, 0n);
const pairOf = (position: OpenPosition) => `${position.pool.base.symbol} / ${position.pool.quote.symbol}`;

/** The network cost of one transaction on a position's chain, in cents, at the chosen speed. `MEASURED`: none; a stand-in. */
const SPEED = { standard: 1n, priority: 2n, turbo: 4n } as const;
const costOf = (position: OpenPosition, priority: Settings['priority']) =>
  (position.pool.identity.chain === 'eip155:1' ? 240n : 6n) * SPEED[priority];

const SPEED_LABEL = { standard: 'Standard', priority: 'Fast', turbo: 'Turbo' } as const;
const EXIT_LABEL = { auto: 'Both tokens', native: 'Native token', stable: 'Stablecoin' } as const;

/**
 * What every preview ends with: the network fee, and in one line the settings the transaction is sent with, so a
 * user sees which of their choices apply without a row for each (owner, 2026-10-14: show the calculation and the
 * preferences chosen, nothing else). Slippage and the price impact limit are named only when the action swaps.
 * The fee limit is not a row: it stops the action, with words, when a transaction would pass it.
 */
const sending = (
  positions: readonly OpenPosition[],
  settings: Settings,
  swaps: boolean,
  extras: readonly string[] = [],
) => {
  const costs = positions.map((position) => costOf(position, settings.priority));
  const largest = costs.reduce((most, cost) => (cost > most ? cost : most), 0n);
  const limit = settings.maxGasUsd === 'off' ? null : cents(settings.maxGasUsd);
  const used = [
    SPEED_LABEL[settings.priority],
    settings.mevProtection ? 'MEV protected' : 'Public route',
    `${settings.deadlineSeconds}s limit`,
    ...extras,
  ];
  return {
    cost: sumOf(costs),
    rows: [
      // Slippage and the price impact limit matter only to a swap.
      ...(swaps
        ? [
            {
              label: 'Slippage',
              value: `${settings.slippagePercent === 'auto' ? 'Auto, by token' : `${settings.slippagePercent}%`} · impact up to ${settings.priceImpactPercent}%`,
            },
          ]
        : []),
      {
        label: 'Network fee',
        value: `${usd(sumOf(costs))}${positions.length > 1 ? ` · ${plural(positions.length, 'transaction')}` : ''}`,
      },
      { label: 'Sent with', value: used.join(' · ') },
    ],
    blocked: () =>
      limit !== null && largest > limit
        ? `A transaction costs ${usd(largest)}, above your fee limit of ${usd(limit)}. Change it in Settings.`
        : null,
  };
};

const receiveField = {
  id: 'receive',
  kind: 'choice',
  label: 'Receive as',
  options: (['auto', 'native', 'stable'] as const).map((value) => ({ value, label: EXIT_LABEL[value] })),
} as const;

const swapsFor = (receive: string | undefined) => receive !== undefined && receive !== 'auto';

/**
 * What a payout comes to, as rows: in both tokens, the amounts of each; swapped to one asset, about how much in
 * dollars and the least the slippage setting lets it be.
 */
const payout = (
  dollars: number,
  receive: string | undefined,
  settings: Settings,
  amounts: { base: number; quote: number; position: OpenPosition } | null,
) => {
  if (!swapsFor(receive))
    return [
      {
        label: 'You receive',
        value: amounts
          ? `${tokens(amounts.base)} ${amounts.position.pool.base.symbol} + ${tokens(amounts.quote)} ${amounts.position.pool.quote.symbol}`
          : `${usdOf(dollars)} in the tokens of each pool`,
      },
    ];
  const asset = receive === 'stable' ? 'stablecoin' : 'native token';
  return [
    { label: 'You receive', value: `≈ ${usdOf(dollars)} in ${asset}` },
    {
      label: 'At least',
      // On auto the slippage is the token's, known once the swap is quoted.
      value:
        settings.slippagePercent === 'auto'
          ? 'Set by the quote, at the token’s slippage'
          : usdOf(dollars * (1 - Number(settings.slippagePercent) / 100)),
    },
  ];
};

/**
 * What an operation over `positions` is sent as: their ids, and their chain when they share one; positions on several
 * chains are one batch the backend splits by chain (`chain: null`).
 */
const onPositions = (kind: OperationKind, positions: readonly OpenPosition[]) => () => {
  const chains = new Set(positions.map((position) => position.pool.identity.chain));
  const [only] = chains;
  return { kind, subjects: positions.map((position) => position.id), chain: chains.size === 1 ? (only ?? null) : null };
};

export const claimSpec = (
  positions: readonly OpenPosition[],
  settings: Settings,
  done: (outcome: Outcome) => void,
): ActionSpec => {
  const total = sumOf(positions.map((position) => cents(position.unclaimedUsd)));
  const fees = usd(total);
  const single = positions.length === 1 ? positions[0] : undefined;
  return {
    title: single ? `Claim fees · ${pairOf(single)}` : `Claim fees of ${plural(positions.length, 'position')}`,
    initial: { receive: settings.exitAsset },
    fields: () => [receiveField],
    rows: (values) => {
      const send = sending(positions, settings, swapsFor(values.receive));
      return [
        { label: 'Fees', value: fees },
        ...payout(
          Number(total) / 100,
          values.receive,
          settings,
          single
            ? { base: Number(single.unclaimed.base), quote: Number(single.unclaimed.quote), position: single }
            : null,
        ),
        ...send.rows,
      ];
    },
    blocked: (values) => sending(positions, settings, swapsFor(values.receive)).blocked(),
    commit: () => `Claim ${fees}`,
    // A claim in progress says what it does, not how much (owner, 2026-10-15): the amount is in its preview.
    progress: () => 'Claiming fees',
    done: () => `Claimed ${fees} in fees`,
    onConfirmed: () => done({ kind: 'claimed', ids: positions.map((position) => position.id) }),
    operation: onPositions('claim-fees', positions),
  };
};

export const closeSpec = (
  positions: readonly OpenPosition[],
  settings: Settings,
  done: (outcome: Outcome) => void,
): ActionSpec => {
  const single = positions.length === 1 ? positions[0] : undefined;
  const values = positions.map(worthOf);
  const value = values.every((item) => item !== null) ? sumOf(values.map((item) => item ?? 0n)) : null;
  const fees = sumOf(positions.map((position) => cents(position.unclaimedUsd)));
  // One position can be taken out in part; several are closed whole.
  const percentOf = (chosen: string | undefined) => (single ? Number(chosen ?? '100') : 100);
  const name = single ? `Close · ${pairOf(single)}` : `Close ${plural(positions.length, 'position')}`;
  return {
    title: name,
    initial: { receive: settings.exitAsset, percent: '100' },
    fields: () => [
      ...(single
        ? [
            {
              id: 'percent',
              kind: 'choice' as const,
              label: 'Withdraw',
              options: ['100', '50', '25'].map((percent) => ({
                value: percent,
                label: percent === '100' ? 'All, and close' : `${percent}%`,
                ...(value === null ? {} : { aside: usd((value * BigInt(percent)) / 100n) }),
              })),
            },
          ]
        : []),
      receiveField,
    ],
    rows: (chosen) => {
      const percent = percentOf(chosen.percent);
      const part = value === null ? null : (value * BigInt(percent)) / 100n;
      const send = sending(positions, settings, swapsFor(chosen.receive));
      return [
        {
          label: percent < 100 ? `${percent}% of the position` : 'Position',
          value: part === null ? 'Not valued' : usd(part),
        },
        { label: 'Unclaimed fees', value: usd(fees) },
        ...(part === null
          ? []
          : payout(
              Number(part + fees) / 100,
              chosen.receive,
              settings,
              single
                ? {
                    base: (Number(single.amounts.base) * percent) / 100 + Number(single.unclaimed.base),
                    quote: (Number(single.amounts.quote) * percent) / 100 + Number(single.unclaimed.quote),
                    position: single,
                  }
                : null,
            )),
        ...send.rows,
      ];
    },
    blocked: (chosen) =>
      value === null
        ? 'The value of a position is not known, so what it pays out cannot be shown.'
        : sending(positions, settings, swapsFor(chosen.receive)).blocked(),
    progress: (chosen) => {
      const percent = percentOf(chosen.percent);
      if (percent < 100) return `Withdrawing ${percent}% of ${single ? pairOf(single) : 'the position'}`;
      return single ? `Closing ${pairOf(single)}` : `Closing ${plural(positions.length, 'position')}`;
    },
    commit: (chosen) => {
      const percent = percentOf(chosen.percent);
      return percent < 100
        ? `Withdraw ${percent}%`
        : single
          ? 'Close position'
          : `Close ${plural(positions.length, 'position')}`;
    },
    done: (chosen) => {
      const percent = percentOf(chosen.percent);
      return percent < 100
        ? `Withdrew ${percent}% of ${single ? pairOf(single) : 'the position'}`
        : `Closed ${plural(positions.length, 'position')}`;
    },
    onConfirmed: (chosen) => {
      const percent = percentOf(chosen.percent);
      done(
        single && percent < 100
          ? { kind: 'withdrawn', id: single.id, percent }
          : { kind: 'closed', ids: positions.map((position) => position.id) },
      );
    },
    // Part of one position is a withdrawal; all of it, or several, a close.
    operation: (chosen) => onPositions(single && percentOf(chosen.percent) < 100 ? 'remove' : 'close', positions)(),
  };
};

/** The widths a range can be moved to, each side of the price in percent. `settings` is the user's own range. */
const WIDTHS = [
  { value: 'settings', label: 'My range' },
  { value: '5', label: '±5%', aside: 'Narrow' },
  { value: '15', label: '±15%', aside: 'Balanced' },
  { value: '30', label: '±30%', aside: 'Wide' },
] as const;

/** The edges a range moves to around a price, from a width or from the user's setting. */
export const rangeAround = (price: number, width: string, settings: Settings) => {
  const [below, above] =
    width === 'settings'
      ? [Number(settings.zapRangeLow), Number(settings.zapRangeHigh)]
      : [-Number(width), Number(width)];
  return { low: price * (1 + below / 100), high: price * (1 + above / 100) };
};

/**
 * The part of a concentrated position's value held in the base token at a price, from the formula of a tick range
 * (`x = L(1/√P − 1/√Pb)`, `y = L(√P − √Pa)`); all base below the range, all quote above it.
 */
export const baseShareAt = (price: number, low: number, high: number) => {
  if (price <= low) return 1;
  if (price >= high) return 0;
  const base = (1 / Math.sqrt(price) - 1 / Math.sqrt(high)) * price;
  const quote = Math.sqrt(price) - Math.sqrt(low);
  return base / (base + quote);
};

const priceText = (value: number) => formatPrice(String(value)) ?? '—';
/** A range in words: its two edges, or "Full range" for liquidity across every price. */
export const rangeText = (position: OpenPosition) =>
  position.rangeLow === null || position.rangeHigh === null
    ? 'Full range'
    : `${priceText(Number(position.rangeLow))} – ${priceText(Number(position.rangeHigh))}`;

/** What a rebalance has to swap so the position fits its new range: the dollars and the direction. */
const swapFor = (position: OpenPosition, width: string, settings: Settings) => {
  const value = worthOf(position);
  if (value === null || value <= 0n) return null;
  const price = Number(position.price);
  const range = rangeAround(price, width, settings);
  const now = (Number(position.amounts.base) * price) / (Number(value) / 100);
  const wanted = baseShareAt(price, range.low, range.high);
  const dollars = (Math.abs(now - wanted) * Number(value)) / 100;
  const [from, to] =
    now > wanted
      ? [position.pool.base.symbol, position.pool.quote.symbol]
      : [position.pool.quote.symbol, position.pool.base.symbol];
  return { dollars, text: dollars < 0.01 ? 'None' : `${usdOf(dollars)} ${from} → ${to}` };
};

export const rebalanceSpec = (
  positions: readonly OpenPosition[],
  settings: Settings,
  done: (outcome: Outcome) => void,
): ActionSpec => {
  const single = positions.length === 1 ? positions[0] : undefined;
  const mine = `${settings.zapRangeLow}% to +${settings.zapRangeHigh}%`;
  return {
    title: single ? `Rebalance · ${pairOf(single)}` : `Rebalance ${plural(positions.length, 'position')}`,
    initial: { width: 'settings' },
    fields: () => [
      {
        id: 'width',
        kind: 'choice',
        label: 'New range',
        options: WIDTHS.map((width) => ({
          value: width.value,
          label: width.label,
          aside: width.value === 'settings' ? mine : width.aside,
        })),
      },
    ],
    rows: (values) => {
      const width = values.width ?? 'settings';
      const send = sending(positions, settings, true);
      if (single) {
        const range = rangeAround(Number(single.price), width, settings);
        return [
          { label: 'Price', value: priceText(Number(single.price)) },
          { label: 'Range', value: `${rangeText(single)} → ${priceText(range.low)} – ${priceText(range.high)}` },
          { label: 'Swap', value: swapFor(single, width, settings)?.text ?? 'Not valued' },
          ...send.rows,
        ];
      }
      const swaps = positions.map((position) => swapFor(position, width, settings)?.dollars ?? 0);
      return [
        { label: 'Positions', value: String(positions.length) },
        { label: 'Swaps', value: usdOf(swaps.reduce((sum, item) => sum + item, 0)) },
        ...send.rows,
      ];
    },
    blocked: () => sending(positions, settings, true).blocked(),
    commit: () => (single ? 'Rebalance' : `Rebalance ${plural(positions.length, 'position')}`),
    progress: () => (single ? `Rebalancing ${pairOf(single)}` : `Rebalancing ${plural(positions.length, 'position')}`),
    done: () => (single ? `Rebalanced ${pairOf(single)}` : `Rebalanced ${plural(positions.length, 'position')}`),
    operation: onPositions('rebalance', positions),
    onConfirmed: (values) => {
      const width = values.width ?? 'settings';
      const ranges = Object.fromEntries(
        positions.map((position) => [position.id, rangeAround(Number(position.price), width, settings)]),
      );
      done({ kind: 'ranged', ranges });
    },
  };
};

export const addSpec = (position: OpenPosition, settings: Settings, done: (outcome: Outcome) => void): ActionSpec => {
  const pair = pairOf(position);
  const price = Number(position.price);
  // The split the range takes at the price: a full range is half and half by value.
  const share =
    position.rangeLow === null || position.rangeHigh === null
      ? 0.5
      : baseShareAt(price, Number(position.rangeLow), Number(position.rangeHigh));
  const extras = [
    ...(settings.autoWrapNative ? ['auto-wrap'] : []),
    ...(settings.gasReserve ? ['gas reserve kept'] : []),
  ];
  return {
    title: `Add liquidity · ${pair}`,
    initial: settings.zapUsd > 0 ? { amount: String(settings.zapUsd) } : {},
    fields: () => [{ id: 'amount', kind: 'amount', label: 'Amount', unit: 'USD' }],
    rows: (values) => {
      const dollars = Number(values.amount ?? '0') || 0;
      return [
        { label: 'Range', value: rangeText(position) },
        {
          label: 'Split',
          value: `${usdOf(dollars * share)} ${position.pool.base.symbol} + ${usdOf(dollars * (1 - share))} ${position.pool.quote.symbol}`,
        },
        {
          label: 'Swap',
          value: settings.zapAutoBalance ? 'From your wallet to this split' : 'None, your tokens as they are',
        },
        ...sending([position], settings, settings.zapAutoBalance, extras).rows,
      ];
    },
    blocked: () => sending([position], settings, settings.zapAutoBalance, extras).blocked(),
    commit: (values) => `Add $${values.amount ?? ''}`,
    progress: (values) => `Adding $${values.amount ?? ''} to ${pair}`,
    done: (values) => `Added $${values.amount ?? ''} to ${pair}`,
    onConfirmed: (values) => done({ kind: 'added', id: position.id, cents: cents(values.amount ?? '0') }),
    operation: onPositions('add', [position]),
  };
};

/**
 * Whether an action goes at once, with no preview (owner, 2026-10-14): only when "Review before sending" is off,
 * only when everything it needs is already known from the settings (a choice has its option, an amount its
 * value), and only when no limit stops it. Otherwise the preview opens, so nothing is sent on a guess.
 */
export const sendsAtOnce = (spec: ActionSpec, review: boolean) => {
  if (review) return false;
  const initial = spec.initial ?? {};
  const known = spec.fields(initial).every((field) => field.kind === 'choice' || Boolean(initial[field.id]));
  return known && !spec.blocked?.(initial);
};

/** Where a price is against a range, by the API's rule: near an edge in the outer tenth at either end. */
const stateIn = (price: number, low: number, high: number): OpenPosition['state'] => {
  const at = (price - low) / (high - low);
  return at < 0 || at > 1 ? 'out-of-range' : at <= 0.1 || at >= 0.9 ? 'near-edge' : 'in-range';
};

const centsText = (amount: bigint) =>
  `${amount < 0n ? '-' : ''}${(amount < 0n ? -amount : amount) / 100n}.${String((amount < 0n ? -amount : amount) % 100n).padStart(2, '0')}`;
/** A token amount scaled by a whole percent, as text. A stand-in for the amounts the API sends after a change. */
const scaleText = (text: string, percent: number) => String((Number(text) * percent) / 100);

/**
 * The list as it stands after the actions that went through, until the next answer of the API says the same. The
 * demo signer moves no funds, so this is the only place an action shows.
 */
export const applyOutcomes = (positions: readonly OpenPosition[], outcomes: readonly Outcome[]): OpenPosition[] =>
  outcomes.reduce<OpenPosition[]>(
    (list, outcome) =>
      list.flatMap((position): OpenPosition[] => {
        const ids = 'ids' in outcome ? outcome.ids : 'ranges' in outcome ? Object.keys(outcome.ranges) : [outcome.id];
        if (!ids.includes(position.id)) return [position];
        const claimed = { ...position, unclaimedUsd: '0.00', unclaimed: { base: '0', quote: '0' } };
        const value = worthOf(position);
        switch (outcome.kind) {
          case 'closed':
            return [];
          case 'claimed':
            return [claimed];
          case 'withdrawn': {
            const kept = 100 - outcome.percent;
            return [
              {
                ...claimed,
                valueUsd:
                  value === null || !isExact(position.valueUsd)
                    ? position.valueUsd
                    : { ...position.valueUsd, value: centsText((value * BigInt(kept)) / 100n) },
                depositUsd: centsText((cents(position.depositUsd) * BigInt(kept)) / 100n),
                amounts: {
                  base: scaleText(position.amounts.base, kept),
                  quote: scaleText(position.amounts.quote, kept),
                },
              },
            ];
          }
          case 'ranged': {
            const range = outcome.ranges[position.id];
            if (!range) return [position];
            return [
              {
                ...position,
                state: stateIn(Number(position.price), range.low, range.high),
                rangeLow: String(range.low),
                rangeHigh: String(range.high),
              },
            ];
          }
          case 'added':
            return [
              {
                ...position,
                valueUsd:
                  value === null || !isExact(position.valueUsd)
                    ? position.valueUsd
                    : { ...position.valueUsd, value: centsText(value + outcome.cents) },
                depositUsd: centsText(cents(position.depositUsd) + outcome.cents),
                ...(value === null || value <= 0n
                  ? {}
                  : {
                      amounts: {
                        base: String((Number(position.amounts.base) * Number(value + outcome.cents)) / Number(value)),
                        quote: String((Number(position.amounts.quote) * Number(value + outcome.cents)) / Number(value)),
                      },
                    }),
              },
            ];
        }
        return [position];
      }),
    [...positions],
  );
