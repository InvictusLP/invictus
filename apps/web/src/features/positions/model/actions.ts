import {
  addRatios,
  compareRatios,
  createRatio,
  divideRatios,
  multiplyRatios,
  parseRatio,
  type Ratio,
  subtractRatios,
} from '@invictus/core';
import type { ActionSpec } from '@/features/actions';
import type { OpenPosition, OperationRequest } from '@/internal/schemas/private';
import { formatPrice, formatUsdCents } from '@/lib/format';
import { isExact, shownValue } from '@/lib/measured';
import { type Preferences, speedOf } from '@/lib/preference-values';
import { amountsOf, isFullRange, unclaimedOf } from './read';

// The actions on open positions, one or many at once, each built from the user's settings (DESIGN.md 7, Settings
// dialog): what a close pays out in, the range a rebalance moves to, the amount an add starts at, and the slippage,
// time limit, speed, private route and fee limit every transaction is sent with. Pure, so the rules can be tested.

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
/** The sum, or null when one part is not known: a part that is missing is never added as zero. */
const knownSum = (values: readonly (bigint | null)[]) =>
  values.every((value) => value !== null) ? sumOf(values.map((value) => value ?? 0n)) : null;
/** The unclaimed fees of the positions together, in cents, or null while one of them is not read. */
const feesOf = (positions: readonly OpenPosition[]) =>
  knownSum(
    positions.map((position) => {
      const fees = shownValue(position.unclaimedUsd);
      return fees === null ? null : cents(fees);
    }),
  );
/** A cent amount in words, or what is missing. */
const usdOrUnknown = (amount: bigint | null) => (amount === null ? 'Not read' : usd(amount));
/** The tokens a single position pays out with a part of its liquidity, or null while one of them is not read. */
const tokensOut = (position: OpenPosition, percent: number) => {
  const unclaimed = unclaimedOf(position);
  if (unclaimed === null) return null;
  const held = amountsOf(position);
  return {
    base: (Number(held.base) * percent) / 100 + Number(unclaimed.base),
    quote: (Number(held.quote) * percent) / 100 + Number(unclaimed.quote),
    position,
  };
};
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

const idsOf = (positions: readonly OpenPosition[]) => positions.map((position) => position.id);
/** What a payout is received as, from the dialog's choice; the settings' own when none was chosen. */
const exitOf = (chosen: string | undefined, settings: Settings) =>
  chosen === 'native' || chosen === 'stable' || chosen === 'auto' ? chosen : settings.exitAsset;

export const claimSpec = (positions: readonly OpenPosition[], settings: Settings, onDone: () => void): ActionSpec => {
  const total = feesOf(positions);
  const fees = usdOrUnknown(total);
  const single = positions.length === 1 ? positions[0] : undefined;
  return {
    title: single ? `Claim fees · ${pairOf(single)}` : `Claim fees of ${plural(positions.length, 'position')}`,
    initial: { receive: settings.exitAsset },
    fields: () => [receiveField],
    rows: (values) => {
      const send = sending(positions, settings, swapsFor(values.receive));
      return [
        { label: 'Fees', value: fees },
        ...(total === null
          ? []
          : payout(Number(total) / 100, values.receive, settings, single ? tokensOut(single, 0) : null)),
        ...send.rows,
      ];
    },
    blocked: (values) =>
      total === null
        ? 'The unclaimed fees are not read yet.'
        : sending(positions, settings, swapsFor(values.receive)).blocked(),
    commit: () => `Claim ${fees}`,
    // A claim in progress says what it does, not how much (owner, 2026-10-15): the amount is in its preview.
    progress: () => 'Claiming fees',
    done: () => `Claimed ${fees} in fees`,
    onConfirmed: onDone,
    operation: (values): OperationRequest => ({
      kind: 'claim-fees',
      target: { positionIds: idsOf(positions) },
      exitAsset: exitOf(values.receive, settings),
      speed: speedOf(settings.priority),
    }),
  };
};

export const closeSpec = (positions: readonly OpenPosition[], settings: Settings, onDone: () => void): ActionSpec => {
  const single = positions.length === 1 ? positions[0] : undefined;
  const values = positions.map(worthOf);
  const value = values.every((item) => item !== null) ? sumOf(values.map((item) => item ?? 0n)) : null;
  const fees = feesOf(positions);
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
        { label: 'Unclaimed fees', value: usdOrUnknown(fees) },
        ...(part === null || fees === null
          ? []
          : payout(Number(part + fees) / 100, chosen.receive, settings, single ? tokensOut(single, percent) : null)),
        ...send.rows,
      ];
    },
    blocked: (chosen) =>
      value === null || fees === null
        ? 'The value or the fees of a position are not known, so what it pays out cannot be shown.'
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
    onConfirmed: onDone,
    // Part of one position is a withdrawal; all of it, or several, a close.
    operation: (chosen): OperationRequest => {
      const common = {
        exitAsset: exitOf(chosen.receive, settings),
        slippage: settings.slippagePercent,
        speed: speedOf(settings.priority),
      };
      const percent = percentOf(chosen.percent);
      return single && percent < 100
        ? { kind: 'remove', positionId: single.id, percent: String(percent), ...common }
        : { kind: 'close', positionIds: idsOf(positions), ...common };
    },
  };
};

/** The widths a range can be moved to, each side of the price in percent. `settings` is the user's own range. */
const WIDTHS = [
  { value: 'settings', label: 'My range' },
  { value: '5', label: '±5%', aside: 'Narrow' },
  { value: '15', label: '±15%', aside: 'Balanced' },
  { value: '30', label: '±30%', aside: 'Wide' },
] as const;

/** The edges of a range in percent from the price, from a width or from the user's setting: `-5` and `5` is ±5%. */
const edgesOf = (width: string, settings: Settings) =>
  width === 'settings' ? [String(settings.zapRangeLow), String(settings.zapRangeHigh)] : [`-${width}`, width];

/** Exact decimal text for a range edge: products of decimal prices and percents always terminate. */
const edgeText = (value: Ratio) => {
  const negative = value.numerator < 0n;
  const numerator = negative ? -value.numerator : value.numerator;
  let remainder = numerator % value.denominator;
  let fraction = '';
  while (remainder !== 0n) {
    remainder *= 10n;
    fraction += remainder / value.denominator;
    remainder %= value.denominator;
  }
  return `${negative ? '-' : ''}${numerator / value.denominator}${fraction ? `.${fraction}` : ''}`;
};

const ZERO = createRatio(0n, 1n);
const ONE = createRatio(1n, 1n);
const HUNDRED = createRatio(100n, 1n);

/** The edges a range moves to around a decimal price, without rounding the price or the percent. */
export const rangeAround = (price: string, width: string, settings: Settings) => {
  const [below = '0', above = '0'] = edgesOf(width, settings);
  const edge = (percent: string) =>
    edgeText(multiplyRatios(parseRatio(price), addRatios(ONE, divideRatios(parseRatio(percent), HUNDRED))));
  return { low: edge(below), high: edge(above) };
};

/** Integer square root, rounded down. */
const sqrtInteger = (value: bigint) => {
  if (value < 2n) return value;
  let root = value;
  let next = (root + 1n) / 2n;
  while (next < root) {
    root = next;
    next = (root + value / root) / 2n;
  }
  return root;
};

/**
 * Square roots of price ratios use 36 fractional decimal places, rounded down, independently of the USD price's
 * magnitude. All subsequent arithmetic is rational. If that precision erases an interior share, fail closed.
 */
const sqrtRatio = (value: Ratio) => {
  const scale = 10n ** 36n;
  return createRatio(sqrtInteger((value.numerator * scale * scale) / value.denominator), scale);
};

/**
 * The base token's share by value from x = L(1/√P − 1/√Pb), y = L(√P − √Pa). Normalize edges by P before taking
 * square roots so tiny prices retain the same precision as large ones. Outside the range the share is exact.
 */
export const baseShareAt = (priceText: string, lowText: string, highText: string): Ratio | null => {
  const price = parseRatio(priceText);
  const low = parseRatio(lowText);
  const high = parseRatio(highText);
  if (compareRatios(price, ZERO) <= 0 || compareRatios(low, ZERO) < 0 || compareRatios(low, high) >= 0) return null;
  if (compareRatios(price, low) <= 0) return ONE;
  if (compareRatios(price, high) >= 0) return ZERO;
  const base = subtractRatios(ONE, divideRatios(ONE, sqrtRatio(divideRatios(high, price))));
  const quote = subtractRatios(ONE, sqrtRatio(divideRatios(low, price)));
  if (compareRatios(base, ZERO) <= 0 || compareRatios(quote, ZERO) <= 0) return null;
  return divideRatios(base, addRatios(base, quote));
};

/** Round a rational USD estimate once, to the nearest cent; half cents round away from zero. */
const usdRatio = (value: Ratio) => {
  const magnitude = value.numerator < 0n ? -value.numerator : value.numerator;
  const rounded = (magnitude * 200n + value.denominator) / (2n * value.denominator);
  return usd(value.numerator < 0n ? -rounded : rounded);
};

const priceText = (value: string) => formatPrice(value) ?? '—';

/** A range in words: its two edges, or "Full range" for liquidity across every price. */
export const rangeText = (position: OpenPosition) => {
  if (isFullRange(position)) return 'Full range';
  const low = shownValue(position.rangeLow);
  const high = shownValue(position.rangeHigh);
  return low === null || high === null ? 'Not known' : `${priceText(low)} – ${priceText(high)}`;
};

/** What a rebalance has to swap so the position fits its new range: the dollars and the direction. */
const swapFor = (position: OpenPosition, width: string, settings: Settings) => {
  const valueText = isExact(position.valueUsd) ? position.valueUsd.value : null;
  const price = shownValue(position.price);
  if (valueText === null || price === null) return null;
  const value = parseRatio(valueText);
  if (compareRatios(value, ZERO) <= 0) return null;
  const range = rangeAround(price, width, settings);
  const wanted = baseShareAt(price, range.low, range.high);
  if (wanted === null) return null;
  const held = multiplyRatios(parseRatio(amountsOf(position).base), parseRatio(price));
  const difference = subtractRatios(held, multiplyRatios(value, wanted));
  const dollars = createRatio(
    difference.numerator < 0n ? -difference.numerator : difference.numerator,
    difference.denominator,
  );
  const [from, to] =
    compareRatios(difference, ZERO) > 0
      ? [position.pool.base.symbol, position.pool.quote.symbol]
      : [position.pool.quote.symbol, position.pool.base.symbol];
  return {
    dollars,
    text: compareRatios(dollars, parseRatio('0.01')) < 0 ? 'None' : `${usdRatio(dollars)} ${from} → ${to}`,
  };
};

export const rebalanceSpec = (
  positions: readonly OpenPosition[],
  settings: Settings,
  onDone: () => void,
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
        const price = shownValue(single.price);
        if (price === null) return [{ label: 'Price', value: 'Not known' }, ...send.rows];
        const range = rangeAround(price, width, settings);
        return [
          { label: 'Price', value: priceText(price) },
          { label: 'Range', value: `${rangeText(single)} → ${priceText(range.low)} – ${priceText(range.high)}` },
          { label: 'Swap', value: swapFor(single, width, settings)?.text ?? 'Not valued' },
          ...send.rows,
        ];
      }
      const swaps = positions.map((position) => swapFor(position, width, settings)?.dollars ?? null);
      const known = swaps.every((item) => item !== null);
      return [
        { label: 'Positions', value: String(positions.length) },
        {
          label: 'Swaps',
          value: known
            ? usdRatio(swaps.reduce<Ratio>((sum, item) => addRatios(sum, item ?? ZERO), ZERO))
            : 'Not valued',
        },
        ...send.rows,
      ];
    },
    blocked: (values) =>
      positions.some((position) => shownValue(position.price) === null)
        ? 'The price of a position is not known, so its new range cannot be set.'
        : positions.some((position) => swapFor(position, values.width ?? 'settings', settings) === null)
          ? 'The swap for a position is not valued, so it cannot be rebalanced.'
          : sending(positions, settings, true).blocked(),
    commit: () => (single ? 'Rebalance' : `Rebalance ${plural(positions.length, 'position')}`),
    progress: () => (single ? `Rebalancing ${pairOf(single)}` : `Rebalancing ${plural(positions.length, 'position')}`),
    done: () => (single ? `Rebalanced ${pairOf(single)}` : `Rebalanced ${plural(positions.length, 'position')}`),
    // One operation per position (the contract takes one), each range around the price the server builds at.
    operation: (values): OperationRequest[] => {
      const [lowPercent = '0', highPercent = '0'] = edgesOf(values.width ?? 'settings', settings);
      return positions.map((position) => ({
        kind: 'rebalance',
        positionId: position.id,
        range: { lowPercent, highPercent },
        strategy: position.liquidity.strategy ?? 'spot',
        slippage: settings.slippagePercent,
        speed: speedOf(settings.priority),
      }));
    },
    onConfirmed: onDone,
  };
};

/** Why an add rests for now; see `addSpec`. */
export const ADD_NEEDS_QUOTE = 'Adding to a position is quoted by its pool first; that quote is not ready yet.';

export const addSpec = (position: OpenPosition, settings: Settings, onDone: () => void): ActionSpec => {
  const pair = pairOf(position);
  const price = shownValue(position.price);
  const low = shownValue(position.rangeLow);
  const high = shownValue(position.rangeHigh);
  // The split the range takes at the price: a full range is half and half by value; null while either is not known.
  const share = isFullRange(position)
    ? parseRatio('0.5')
    : price === null || low === null || high === null
      ? null
      : baseShareAt(price, low, high);
  const extras = [
    ...(settings.autoWrapNative ? ['auto-wrap'] : []),
    ...(settings.gasReserve ? ['gas reserve kept'] : []),
  ];
  return {
    title: `Add liquidity · ${pair}`,
    initial: settings.zapUsd > 0 ? { amount: String(settings.zapUsd) } : {},
    fields: () => [{ id: 'amount', kind: 'amount', label: 'Amount', unit: 'USD' }],
    rows: (values) => {
      const dollars = /^\d+(?:\.\d+)?$/.test(values.amount ?? '') ? parseRatio(values.amount ?? '0') : ZERO;
      return [
        { label: 'Range', value: rangeText(position) },
        {
          label: 'Split',
          value:
            share === null
              ? 'Not known'
              : `${usdRatio(multiplyRatios(dollars, share))} ${position.pool.base.symbol} + ${usdRatio(multiplyRatios(dollars, subtractRatios(ONE, share)))} ${position.pool.quote.symbol}`,
        },
        {
          label: 'Swap',
          value: settings.zapAutoBalance ? 'From your wallet to this split' : 'None, your tokens as they are',
        },
        ...sending([position], settings, settings.zapAutoBalance, extras).rows,
      ];
    },
    // Fail closed: the contract's add sends each token in base units, which a dollar amount and this preview's split
    // cannot give exactly. It comes back once the add is quoted by the pool, as a deposit is.
    blocked: () => ADD_NEEDS_QUOTE,
    commit: (values) => `Add $${values.amount ?? ''}`,
    progress: (values) => `Adding $${values.amount ?? ''} to ${pair}`,
    done: (values) => `Added $${values.amount ?? ''} to ${pair}`,
    onConfirmed: onDone,
    operation: () => [],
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
