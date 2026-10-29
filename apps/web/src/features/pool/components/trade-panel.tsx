'use client';

import { BIN_WARNING, type DepositFund, type Depth, type PoolDetail, type PoolPathIdentity } from '@invictus/contracts';
import { ArrowDownUp, LoaderCircle } from 'lucide-react';
import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState } from 'react';
import { Logo } from '@/components/identity/logo';
import { ErrorState } from '@/components/states/error-state';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Segmented } from '@/components/ui/segmented';
import { Skeleton } from '@/components/ui/skeleton';
import { ActionDialog, type ActionSpec, useBusy, useSendSpec } from '@/features/actions';
import { formatUsdWhole } from '@/lib/format';
import { logoSrc } from '@/lib/logos';
import { hasValue, shownNumber } from '@/lib/measured';
import type { Preferences } from '@/lib/preference-values';
import { speedOf } from '@/lib/preference-values';
import { isZapRange } from '@/lib/setting-values';
import { useAuth } from '@/providers/auth';
import { usePreferences } from '@/providers/preferences';
import { useBalances } from '../hooks/use-balances';
import { useDepth } from '../hooks/use-pool';
import { useLivePrice } from '../hooks/use-quote';
import { useZapQuote } from '../hooks/use-zap-quote';
import {
  type Amounts,
  afterTyping,
  amountText,
  type BinShape,
  binEdge,
  binIndexOf,
  binsOf,
  type Grid,
  holdsActiveBin,
  type PriceRange,
  presetBins,
  priceText,
  quoteShareOf,
  rangeAround,
  rangeBins,
  shapeCells,
  shareInRange,
  sideOf,
  splitBudget,
  withinBins,
  worthOf,
} from '../model/deposit';
import { depositBlocked, depositPreview, depositRequest } from '../model/deposit-preview.ts';
import { poolSubject } from '../model/listed';
import { amountsProblem, NATIVE_SYMBOL, quoteQuery, rangeProblem, STABLE_SYMBOL } from '../model/zap';
import { AmountRow, CHIP, TokenBadge, type ZapCoin } from './deposit-fields';
import { QuoteView } from './quote-view';
import { RangePicker } from './range-picker';
import { fromPool, SwapPanel } from './swap-panel';

/** The range of the deposit as the workstation holds it: two prices, `full`, or nothing yet while the pool is read. */
export type RangeDraft = PriceRange | 'full' | null;

/** A range so wide it stands for full range when a split is worked out: half and half. */
const FULL_SPLIT = (price: number): PriceRange => ({ low: price * 1e-6, high: price * 1e6 });
/** What a native coin keeps back for the next transaction when the setting asks for it, in US dollars. */
const GAS_RESERVE_USD = 2;
const CHIPS = [25, 50, 75, 100] as const;
/** Zap pays from one coin, swapped into the two tokens; Deposit pays each token as typed (owner, 2026-10-22). */
const MODES = [
  { value: 'zap', label: 'Zap' },
  { value: 'deposit', label: 'Deposit' },
] as const;

/** How the pool's grid places a range: its bins from their origin, free prices on ticks, or nothing to place. */
export const gridOf = (depth: Depth, spacing: PoolDetail['pool']['spacing']): Grid =>
  depth.grid === 'bins' && spacing?.kind === 'bin-step' && depth.bins[0]
    ? { kind: 'bins', origin: Number(depth.bins[0].low), step: spacing.value / 10_000 }
    : depth.grid === 'ticks'
      ? { kind: 'ticks' }
      : { kind: 'none' };

/**
 * The range a deposit starts with: the user's setting around the price, on the pool's grid. On a pool of fine bins
 * that setting can span more bins than one position holds; it then starts at the most a position holds, around it.
 */
const startingRange = (
  grid: Grid,
  price: number,
  preferences: Pick<Preferences, 'zapRangeLow' | 'zapRangeHigh'>,
): RangeDraft => {
  if (grid.kind === 'none') return 'full';
  const range = rangeAround(grid, price, {
    below: Math.round(Number(preferences.zapRangeLow)),
    above: Math.round(Number(preferences.zapRangeHigh)),
  });
  // A bin pool's presets are placed in bins (`presetBins`); this is the range of every other pool.
  return range;
};

export type TradeDraft = {
  fund: DepositFund;
  /** How a bin pool deposit spreads over its bins: a preset and the bins painted over it. */
  shape: BinShape;
  amounts: Amounts;
  /** What a zap pays, typed in its coin. */
  pay: string;
};

type TradePanelProps = {
  identity: PoolPathIdentity;
  detail: PoolDetail;
  liquidityRevision: number | null;
  /** The amount a zap from a list opened the pool with (`?zap=`), when it did. */
  zapAmount: number | null;
  /** The range, held by the workstation so the chart draws and moves the same one. */
  range: RangeDraft;
  onRange: (range: RangeDraft) => void;
  draft?: TradeDraft;
  onDraftChange?: (draft: TradeDraft) => void;
  onReview?: (spec: ActionSpec) => void;
  onSignIn?: () => void;
};

/**
 * Deposit editor shared by the desktop card and mobile task sheet. The workstation holds its range for the chart;
 * a mobile parent also holds its draft across dismissals. Quotes and transaction limits follow the existing
 * deposit flow (D59, WP-45); review is shown unless the user turned it off and nothing stops the operation.
 */
export function TradePanel({
  identity,
  detail,
  liquidityRevision,
  zapAmount,
  range,
  onRange,
  draft,
  onDraftChange,
  onReview,
  onSignIn,
}: TradePanelProps) {
  const preferences = usePreferences();
  const auth = useAuth();
  const sendSpec = useSendSpec();
  const sending = useBusy(poolSubject(identity), 'create-position');
  const depth = useDepth(identity, liquidityRevision);
  const { pool } = detail;
  const chain = pool.identity.chain;
  const balances = useBalances(chain);
  const native = NATIVE_SYMBOL[chain] ?? 'Native';
  const stable = STABLE_SYMBOL[chain] ?? 'USDC';
  // Zap is the mode a deposit opens in (owner, 2026-10-23), paid with the coin the wallet holds the most of by value,
  // until the user picks one; the pick is kept while Deposit is shown, so a return to Zap finds it again.
  const [zapMode, setZapMode] = useState(() => (draft ? draft.fund !== 'tokens' : true));
  const [coinPick, setCoinPick] = useState<ZapCoin | null>(() =>
    draft && draft.fund !== 'tokens' ? draft.fund : null,
  );
  const worthHeld = (symbol: string, fallbackUsd: number) => {
    const held = balances.of(symbol);
    return (held?.amount ?? 0) * (held?.priceUsd ?? fallbackUsd);
  };
  const richest: ZapCoin = native !== stable && worthHeld(native, 0) > worthHeld(stable, 1) ? 'native' : 'stable';
  const coin = coinPick ?? richest;
  const fund: DepositFund = zapMode ? coin : 'tokens';
  const zapping = zapMode;
  const setMode = (mode: (typeof MODES)[number]['value']) => setZapMode(mode === 'zap');
  const chooseCoin = (next: ZapCoin) => {
    setCoinPick(next);
    setZapMode(true);
  };
  const [shape, setShape] = useState<BinShape>(draft?.shape ?? { preset: 'spot', painted: {}, mix: null });
  const [amounts, setAmounts] = useState<Amounts>(draft?.amounts ?? { base: '', quote: '' });
  const [pay, setPay] = useState(draft?.pay ?? '');
  // The part of the spendable coin a chip chose (100 for MAX), kept while the fee it leaves out moves; typing ends it.
  const [chosen, setChosen] = useState<number | null>(null);
  const [review, setReview] = useState<ActionSpec | null>(null);
  // The token a deposit is short of, swapped for in the modal of the swap (owner, 2026-10-23: no auto-balance swap).
  const [topUp, setTopUp] = useState<'base' | 'quote' | null>(null);

  useEffect(() => {
    onDraftChange?.({ fund, shape, amounts, pay });
  }, [fund, shape, amounts, pay, onDraftChange]);

  const price = Number(depth.data?.price ?? Number.NaN);
  // The pool price as the live stream has it, for what follows the active bin; the depth's when there is none yet.
  const livePrice = useLivePrice(identity) ?? price;
  const grid = useMemo(
    (): Grid => (depth.data ? gridOf(depth.data, pool.spacing) : { kind: 'none' }),
    [depth.data, pool.spacing],
  );
  const baseUsd = shownNumber(pool.priceUsd) ?? 0;
  const quoteUsd = shownNumber(detail.quotePriceUsd) ?? 0;
  const prices = useMemo(() => ({ base: baseUsd, quote: quoteUsd }), [baseUsd, quoteUsd]);
  const priced = prices.base > 0 && prices.quote > 0;

  // The range starts from the settings once the pool's grid is known; a pool with no grid is full range. The range the
  // setting placed is kept, so the presets light only while the range is still that one, and not after a move by hand.
  const [placed, setPlaced] = useState<RangeDraft>(null);
  const [narrowedTo, setNarrowedTo] = useState<RangeDraft>(null);
  const place = useCallback(
    (setting: Pick<Preferences, 'zapRangeLow' | 'zapRangeHigh'>) => {
      // A bin pool places the preset in whole bins at the active bin, narrowed to one position's bins on its own side
      // of the price when it is wider; the preset stays lit, and the picker says it was narrowed.
      if (grid.kind === 'bins') {
        const preset = presetBins(grid, livePrice, Number(setting.zapRangeLow), Number(setting.zapRangeHigh));
        setPlaced(preset.range);
        setNarrowedTo(preset.narrowed ? preset.range : null);
        onRange(preset.range);
        return;
      }
      const next = startingRange(grid, price, setting);
      setPlaced(next);
      setNarrowedTo(null);
      onRange(next);
    },
    [grid, price, livePrice, onRange],
  );
  useEffect(() => {
    if (range === null && depth.data && Number.isFinite(price) && price > 0) place(preferences);
  }, [range, depth.data, price, preferences, place]);
  // The presets and the price range of quick settings are one setting (owner, 2026-10-15): a change made there places
  // the range here.
  const settingKey = `${preferences.zapRangeLow}:${preferences.zapRangeHigh}`;
  const seenSetting = useRef(settingKey);
  useEffect(() => {
    if (seenSetting.current === settingKey) return;
    seenSetting.current = settingKey;
    if (range !== null && grid.kind !== 'none' && price > 0) place(preferences);
  }, [settingKey, range, grid.kind, price, preferences, place]);
  const choose = (low: number, high: number) => {
    const setting = { zapRangeLow: String(low), zapRangeHigh: String(high) };
    if (isZapRange(setting.zapRangeLow, setting.zapRangeHigh)) preferences.set(setting);
    place(setting);
  };

  const priceRange = range === null || range === 'full' ? null : range;
  const low = priceRange?.low;
  const high = priceRange?.high;
  const effective = useMemo(
    () => (low !== undefined && high !== undefined ? { low, high } : price > 0 ? FULL_SPLIT(price) : null),
    [low, high, price],
  );

  // The weight of each bin of a bin pool's range, as the shape grid draws it and the quote is sent. It is worked out
  // at the live price, as the quote is: which bins hold which token moves with the active bin, and a shape's peak
  // is often right there (the price the depth was read at can be bins away by now).
  const shaped = useMemo(
    () => (grid.kind === 'bins' && priceRange && livePrice > 0 ? shapeCells(grid, priceRange, livePrice, shape) : null),
    [grid, priceRange, livePrice, shape],
  );
  // The part of the deposit in the quote token: the shape's on a bin pool, the curve's elsewhere.
  const binShare = shaped && effective ? shareInRange(grid, effective, livePrice, shaped.levels) : null;
  const share = effective ? (binShare ?? quoteShareOf(effective, price)) : 0.5;

  // A zap from a list opens with its amount, split as the range takes it and paid with the stable coin.

  // When the range moves, the amounts keep their value and take the range's split (`rebalanceAmounts` of `rebuild`),
  // unless the move came from typing an amount, which set them already.
  const typedMove = useRef(false);
  const last = useRef<string | null>(null);
  const rangeKey = priceRange ? `${priceRange.low}:${priceRange.high}` : String(range);
  useEffect(() => {
    if (last.current === rangeKey) return;
    const first = last.current === null;
    last.current = rangeKey;
    if (first || typedMove.current || !effective || !priced) {
      typedMove.current = false;
      return;
    }
    setAmounts((current) => {
      const worth = worthOf(current, prices);
      return worth > 0 ? splitBudget(worth, effective, price, prices, binShare ?? undefined) : current;
    });
  }, [rangeKey, effective, priced, price, prices, binShare]);

  // The range follows the price (owner, 2026-10-22: the range is aware of the price and moves with it, in the chart as
  // in this panel): as the live price moves, the range moves the same way and keeps its distance from it, a whole
  // number of bins on a bin pool, the same ratio elsewhere, with the bins painted in its shape. A preset stays lit, and
  // the amounts are left as typed: only the user's own moves rebalance them.
  const followed = useRef<number | null>(null);
  // The range and shape the price moved last, so the quote can tell them from the user's own (`drift`).
  const moved = useRef<{ range: PriceRange; shape: BinShape } | null>(null);
  // Only a move of the live price moves the range: the rest is read as it is then.
  const follow = useEffectEvent((livePrice: number) => {
    const before = followed.current;
    followed.current = livePrice;
    if (before === null || !(before > 0) || !(livePrice > 0) || !priceRange || grid.kind === 'none') return;
    let next: PriceRange;
    let nextShape = shape;
    if (grid.kind === 'bins') {
      const delta = binIndexOf(grid, livePrice) - binIndexOf(grid, before);
      if (delta === 0) return;
      const bounds = rangeBins(grid, priceRange);
      next = { low: binEdge(grid, bounds.from + delta), high: binEdge(grid, bounds.to + delta) };
      nextShape = {
        ...shape,
        painted: Object.fromEntries(
          Object.entries(shape.painted).map(([bin, cells]) => [String(Number(bin) + delta), cells]),
        ),
      };
      setShape(nextShape);
    } else {
      const ratio = livePrice / before;
      if (ratio === 1) return;
      next = { low: priceRange.low * ratio, high: priceRange.high * ratio };
    }
    moved.current = { range: next, shape: nextShape };
    typedMove.current = true;
    if (range === placed) setPlaced(next);
    if (range === narrowedTo) setNarrowedTo(next);
    onRange(next);
  });
  useEffect(() => follow(livePrice), [livePrice]);

  const side = effective ? sideOf(effective, livePrice) : 'both';
  const worth = priced ? worthOf(amounts, prices) : null;
  const bins = priceRange ? binsOf(grid, priceRange) : null;

  const type = (which: 'base' | 'quote', text: string) => {
    if (!effective) return setAmounts({ ...amounts, [which]: text });
    // A bin pool whose range holds the price: the other amount follows the shape's split, so the two always fit the
    // range. A deposit pays them as typed, with no swap (owner, 2026-10-23): a token the wallet is short of is swapped
    // for first, from the field's Swap.
    if (binShare !== null && sideOf(effective, livePrice) === 'both') {
      const value = Number(text) || 0;
      const usd = value * (which === 'quote' ? prices.quote : prices.base);
      const part = which === 'quote' ? binShare : 1 - binShare;
      const other = which === 'quote' ? 'base' : 'quote';
      const otherUsd = part > 0 ? (usd / part) * (1 - part) : 0;
      const otherPrice = other === 'quote' ? prices.quote : prices.base;
      setAmounts({
        ...amounts,
        [which]: text,
        [other]: value > 0 && otherPrice > 0 ? amountText(otherUsd / otherPrice) : '',
      });
      return;
    }
    const next = afterTyping(amounts, which, text, effective, price);
    setAmounts(next.amounts);
    if (next.reshape && grid.kind !== 'none') {
      typedMove.current = true;
      onRange(withinBins(grid, rangeAround(grid, price, next.reshape), price));
    }
  };

  // A new token mix moves the amounts with it, their worth kept, so what is typed always fits the shape drawn.
  const reshape = (next: BinShape) => {
    setShape(next);
    if (zapping || next.mix === shape.mix || !priceRange || grid.kind !== 'bins' || !priced) return;
    const total = worthOf(amounts, prices);
    if (!(total > 0)) return;
    const cells = shapeCells(grid, priceRange, livePrice, next);
    const nextShare = shareInRange(grid, priceRange, livePrice, cells.levels);
    setAmounts(splitBudget(total, priceRange, livePrice, prices, nextShare));
  };

  // What a balance allows: the coin itself less, for the native coin, what is kept for gas when the setting asks.
  const usable = (symbol: string) => {
    const held = balances.of(symbol);
    if (!held) return null;
    const reserve = preferences.gasReserve && symbol === native && held.priceUsd ? GAS_RESERVE_USD / held.priceUsd : 0;
    return { amount: Math.max(0, held.amount - reserve), priceUsd: held.priceUsd };
  };
  const fundCoin = fund === 'native' ? native : fund === 'stable' ? stable : null;
  const fundBalance = fundCoin ? usable(fundCoin) : null;
  // The coin's price: from the wallet, else a stable coin is a dollar and the native coin is priced by the pool when
  // the pool holds it or its wrapped form; unknown otherwise, and a zap then has nothing to quote.
  // A coin's logo when the pool holds that very token; otherwise the logo's letter, never another token's logo.
  const logoOf = (symbol: string) => [pool.base, pool.quote].find((token) => token.symbol === symbol)?.logo ?? null;
  const poolPriceOf = (symbol: string) => {
    const holds = (side: string) => side === symbol || side === `W${symbol}`;
    return holds(pool.base.symbol) ? prices.base : holds(pool.quote.symbol) ? prices.quote : 0;
  };
  const coinUsd = !fundCoin ? null : fundBalance?.priceUsd || (fund === 'stable' ? 1 : poolPriceOf(native) || null);

  // A zap is typed in its coin: the two tokens are what it buys, split as the range takes them.
  useEffect(() => {
    if (!zapping || !effective || !priced) return;
    const usd = (Number(pay) || 0) * (coinUsd ?? 0);
    setAmounts(usd > 0 ? splitBudget(usd, effective, price, prices, binShare ?? undefined) : { base: '', quote: '' });
  }, [zapping, pay, coinUsd, effective, priced, price, prices, binShare]);

  // A zap from a list opens with its amount in dollars, paid with the stable coin.
  const opened = useRef(Boolean(draft));
  useEffect(() => {
    if (opened.current || !zapAmount || zapAmount <= 0 || !coinUsd) return;
    opened.current = true;
    setPay(amountText(zapAmount / coinUsd));
  }, [zapAmount, coinUsd]);

  const fill = (which: 'base' | 'quote', percent: number) => {
    if (!effective) return;
    if (fundCoin) {
      if (spendable <= 0) return;
      setChosen(percent);
      setPay(amountText((spendable * percent) / 100, true));
      return;
    }
    const held = usable(which === 'base' ? pool.base.symbol : pool.quote.symbol);
    if (!held || held.amount <= 0) return;
    type(which, amountText((held.amount * percent) / 100));
  };

  const amountIssue = amountsProblem(amounts, worth);
  const rangeIssue = rangeProblem(grid.kind, bins, range === 'full');
  const gate = detail.actions.deposit;
  const depositIssue = gate.enabled ? null : gate.reason;
  const shapeIssue =
    shaped && !shaped.weights.some((weight) => weight > 0) ? 'Paint at least one bin of the shape.' : null;
  // The live price can leave a bin pool's range after it was set; a position always holds the active bin.
  const anchorIssue =
    grid.kind === 'bins' && priceRange && !holdsActiveBin(grid, priceRange, livePrice)
      ? 'The price moved out of your range. A position here holds the bin of the price: move the nearer edge to it.'
      : null;
  const problem = depositIssue ?? rangeIssue ?? anchorIssue ?? shapeIssue ?? amountIssue;
  const query =
    problem === null && range !== null
      ? quoteQuery({
          amounts,
          decimals: { base: pool.base.decimals, quote: pool.quote.decimals },
          fund,
          // A zap swaps the coin into the two tokens; a deposit pays each token as typed, with no swap.
          balance: zapping,
          grid: grid.kind,
          low: priceRange ? priceText(priceRange.low) : '',
          high: priceRange ? priceText(priceRange.high) : '',
          full: range === 'full',
          strategy: shaped?.custom ? 'custom' : shape.preset,
          weights: shaped?.weights ?? null,
          slippage: preferences.slippagePercent,
          speed: speedOf(preferences.priority),
        })
      : null;
  // Only the price moved the question when the range and shape are the ones it moved, and the rest is as asked: the
  // range and the weights then wait for the quote's next ask (owner, 2026-10-23).
  const byPrice = moved.current !== null && moved.current.range === priceRange && moved.current.shape === shape;
  // A zap's two amounts are what its coin buys at the price, so they move with it too: while the coin and its amount
  // are as asked, a new split of them waits as well. Each question keeps the coin and amount it was made of.
  const paid = `${fund}:${pay}`;
  const madeOf = useRef(new Map<string, string>());
  if (query) {
    if (madeOf.current.size > 64) madeOf.current.clear();
    madeOf.current.set(new URLSearchParams(query).toString(), paid);
  }
  const quote = useZapQuote(identity, query, (asked, next) => {
    const split = zapping && madeOf.current.get(new URLSearchParams(asked).toString()) === paid;
    if (!byPrice && !split) return false;
    const rest = (question: Record<string, string>) => {
      const others = { ...question };
      if (byPrice) for (const key of ['low', 'high', 'weights']) delete others[key];
      if (split) for (const key of ['amountBase', 'amountQuote']) delete others[key];
      return new URLSearchParams(others).toString();
    };
    return rest(asked) === rest(next);
  });
  // ADR-0189: a quote past its 20 s is never sent; the button asks for a new one first.
  const current = quote.data && !quote.waiting && !quote.isPlaceholderData && !quote.expired ? quote.data : undefined;
  const stale = quote.data !== undefined && !quote.waiting && (quote.expired || quote.paused);

  // The network fee in the native coin that pays it (owner, 2026-10-23: MAX leaves the fees out, so a zap of all of a
  // coin is short only in a gas spike): the quote's own, or the gas reserve's estimate before there is a quote. A zap
  // in the native coin spends what is left after it, or after the gas reserve when that is more.
  const nativeUsd = balances.of(native)?.priceUsd || poolPriceOf(native) || null;
  const feeUsd = (() => {
    const fee = quote.data?.fees.networkUsd;
    return fee && hasValue(fee) ? Number(fee.value) : GAS_RESERVE_USD;
  })();
  const gas = nativeUsd ? feeUsd / nativeUsd : 0;
  const held = fundCoin ? balances.of(fundCoin) : null;
  const reserve = preferences.gasReserve && nativeUsd ? GAS_RESERVE_USD / nativeUsd : 0;
  const spendable = !held ? 0 : Math.max(0, held.amount - (fundCoin === native ? Math.max(reserve, gas) : 0));
  // A chip's part follows the fee as each quote brings it.
  useEffect(() => {
    if (chosen !== null && spendable > 0) setPay(amountText((spendable * chosen) / 100, true));
  }, [chosen, spendable]);

  // Whether the wallet can pay, as `canFundWallet` of `rebuild`; unknown while there are no balances to read.
  const shortfall = (() => {
    if (balances.status !== 'ready' || worth === null || worth <= 0) return null;
    if (fundCoin) {
      if (!held) return null;
      if (Number(pay) > spendable + 1e-12)
        return fundCoin === native
          ? `Not enough ${fundCoin} for this and the network fee`
          : `Not enough ${fundCoin} in ${balances.wallet ?? 'the wallet'}`;
      // Paid in the stable coin, the network is still paid in the native coin.
      if (fundCoin !== native && gas > 0 && (balances.of(native)?.amount ?? 0) + 1e-12 < gas)
        return `Not enough ${native} for the network fee`;
      return null;
    }
    const base = usable(pool.base.symbol)?.amount ?? 0;
    const quote = usable(pool.quote.symbol)?.amount ?? 0;
    const wantBase = Number(amounts.base) || 0;
    const wantQuote = Number(amounts.quote) || 0;
    if (wantQuote > quote + 1e-9) return `Not enough ${pool.quote.symbol}`;
    if (wantBase > base + 1e-9) return `Not enough ${pool.base.symbol}`;
    return null;
  })();

  const blocked = current ? depositBlocked(current, preferences) : null;
  const total = worth === null ? '' : formatUsdWhole(Math.round(worth));

  // Add asks the quote once more and sends that answer (owner, 2026-10-22: the latest quote, above all on Add).
  const [confirming, setConfirming] = useState(false);
  const send = async () => {
    if (!current) return;
    setConfirming(true);
    const latest = await quote.latest().finally(() => setConfirming(false));
    if (!latest) return;
    const request = balances.walletId && query ? depositRequest(pool, balances.walletId, query, zapping) : null;
    const spec = depositPreview(pool, latest, priceRange, preferences, total, zapping, request);
    if (preferences.confirmTransactions) {
      if (onReview) onReview(spec);
      else setReview(spec);
      return;
    }
    // "Review before sending" is off and nothing stops it: one press sends it, and the toast says how it goes.
    void sendSpec(spec);
  };

  // The one red button: what it says follows what stands in the way. A pool that takes no deposit comes first, as no
  // sign-in would change it; then the session, then what the user can fix in the panel.
  // While a deposit sent from here is on its way, the button says so and turns (owner, 2026-10-15: every action shows
  // its progress where it was pressed); it comes back when the API says how it ended.
  const action = sending
    ? { label: sending.progress, run: () => {}, disabled: true, busy: true }
    : confirming
      ? { label: 'Getting the latest quote', run: () => {}, disabled: true, busy: true }
      : depositIssue
        ? { label: 'Deposits are closed', run: () => {}, disabled: true }
        : auth.status === 'signed-out'
          ? { label: 'Sign in to create a position', run: onSignIn ?? auth.signIn, disabled: false }
          : auth.status === 'loading'
            ? { label: 'Reading your session', run: () => {}, disabled: true }
            : amountIssue
              ? { label: 'Enter an amount', run: () => {}, disabled: true }
              : problem
                ? { label: 'Create position', run: () => {}, disabled: true }
                : shortfall
                  ? { label: shortfall, run: () => {}, disabled: true }
                  : blocked
                    ? { label: 'Over your limits', run: () => {}, disabled: true }
                    : stale && !quote.isFetching
                      ? { label: 'Refresh the quote', run: quote.resume, disabled: false }
                      : !current
                        ? { label: 'Finding the best route', run: () => {}, disabled: true }
                        : { label: `Add ${total}`, run: () => void send(), disabled: false };

  const hint = (which: 'base' | 'quote') =>
    which === 'quote'
      ? side === 'up'
        ? 'Not taken by this range'
        : side === 'down'
          ? '100% of the deposit'
          : `${Math.round(share * 100)}% of the deposit`
      : side === 'down'
        ? 'Not taken by this range'
        : side === 'up'
          ? '100% of the deposit'
          : `${Math.round((1 - share) * 100)}% of the deposit`;
  const coins =
    native === stable
      ? ([['stable', stable]] as const)
      : ([
          ['native', native],
          ['stable', stable],
        ] as const);
  const showChips = fundCoin ? (fundBalance?.amount ?? 0) > 0 : balances.status === 'ready';

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto overscroll-contain p-4">
        {depositIssue ? (
          <p
            role="alert"
            className="rounded-control bg-neg/8 px-4 py-3 text-meta text-neg inset-ring inset-ring-neg/30"
          >
            {depositIssue}
          </p>
        ) : null}

        <section aria-label="Deposit amounts" className="flex flex-col gap-4">
          <Segmented
            aria-label="Pay as"
            tone="mode"
            stretch
            value={zapping ? 'zap' : 'deposit'}
            onValueChange={setMode}
            options={MODES}
          />
          {zapping && fundCoin ? (
            <AmountRow
              label="Pay with"
              name={`Amount of ${fundCoin} to pay`}
              token={{ symbol: fundCoin, logo: logoOf(fundCoin) }}
              tokenSlot={
                coins.length > 1 ? (
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <TokenBadge
                        token={{ symbol: fundCoin, logo: logoOf(fundCoin) }}
                        aria-label={`Pay with ${fundCoin}. Choose another coin`}
                        onClick={() => {}}
                      />
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end" className="w-56">
                      <DropdownMenuLabel>Pay with</DropdownMenuLabel>
                      <DropdownMenuRadioGroup value={coin} onValueChange={(next) => chooseCoin(next as ZapCoin)}>
                        {coins.map(([value, symbol]) => (
                          <DropdownMenuRadioItem key={value} value={value}>
                            <Logo name={symbol} src={logoSrc(logoOf(symbol))} size={16} />
                            <span className="flex-1">{symbol}</span>
                            <span className="num text-fg-dim text-meta">
                              {amountText(usable(symbol)?.amount ?? 0) || '0'}
                            </span>
                          </DropdownMenuRadioItem>
                        ))}
                      </DropdownMenuRadioGroup>
                    </DropdownMenuContent>
                  </DropdownMenu>
                ) : undefined
              }
              value={pay}
              onChange={(next) => {
                setChosen(null);
                setPay(next);
              }}
              balance={fundBalance?.amount ?? null}
              worth={Number(pay) > 0 && coinUsd ? Number(pay) * coinUsd : null}
              error={shortfall}
              chips={showChips ? CHIPS : []}
              onChip={(percent) => fill('quote', percent)}
            />
          ) : (
            (['quote', 'base'] as const).map((which) => {
              const token = which === 'quote' ? pool.quote : pool.base;
              const tokenPrice = which === 'quote' ? prices.quote : prices.base;
              const typed = Number(amounts[which]) || 0;
              const room = usable(token.symbol)?.amount ?? 0;
              return (
                <AmountRow
                  key={which}
                  label={hint(which)}
                  name={`Amount of ${token.symbol} to deposit`}
                  token={token}
                  value={amounts[which]}
                  onChange={(text) => type(which, text)}
                  balance={usable(token.symbol)?.amount ?? null}
                  worth={typed > 0 && tokenPrice > 0 ? typed * tokenPrice : null}
                  error={balances.status === 'ready' && typed > room + 1e-9 ? `Not enough ${token.symbol}` : null}
                  active={which === 'quote' ? side !== 'up' : side !== 'down'}
                  chips={showChips ? CHIPS : []}
                  onChip={(percent) => fill(which, percent)}
                  extra={
                    auth.status === 'signed-in' ? (
                      <button
                        type="button"
                        data-inline
                        aria-label={`Swap for ${token.symbol}`}
                        onClick={() => setTopUp(which)}
                        className={CHIP}
                      >
                        <ArrowDownUp aria-hidden className="mr-1 size-3" />
                        Swap
                      </button>
                    ) : null
                  }
                />
              );
            })
          )}
          {amountIssue && (zapping ? pay : amounts.base || amounts.quote) ? (
            <p className="text-meta text-neg">{amountIssue}</p>
          ) : null}
        </section>

        {/* The amounts come first (owner, 2026-10-22), so the shape and the token mix below start from them. */}
        <section aria-label="Price range" className="flex flex-col gap-2 border-line-soft border-t pt-4">
          {depth.isPending ? (
            <Skeleton className="h-60 w-full" />
          ) : depth.isError ? (
            <ErrorState
              title="The liquidity could not be loaded"
              error={depth.error}
              onRetry={() => void depth.refetch()}
            />
          ) : grid.kind === 'none' || !depth.data || depth.data.bins.length === 0 ? (
            <div className="flex flex-col gap-1.5 rounded-panel bg-well px-4 py-3 inset-ring inset-ring-line">
              <span className="font-medium text-white">Full range</span>
              <span className="text-fg-soft text-meta">
                {grid.kind === 'none'
                  ? 'This pool spreads its liquidity over every price: a deposit always earns while the pool trades.'
                  : 'This pool has no liquidity by price to place a range on yet: the deposit is full range.'}
              </span>
            </div>
          ) : range !== null ? (
            <RangePicker
              depth={depth.data}
              price={livePrice}
              grid={grid}
              range={priceRange}
              onRange={(next) => onRange(next ?? 'full')}
              shape={shape}
              onShape={reshape}
              shaped={shaped}
              spacing={pool.spacing}
              problem={rangeIssue ?? anchorIssue ?? shapeIssue}
              notice={
                narrowedTo !== null && range === narrowedTo
                  ? `A deposit here spans at most ${BIN_WARNING.most} bins: the preset was narrowed to them, on its side of the price.`
                  : null
              }
              baseSymbol={pool.base.symbol}
              quoteSymbol={pool.quote.symbol}
              marketCap={shownNumber(pool.marketCapUsd)}
              worth={worth}
              prices={prices}
              setting={
                range === placed
                  ? { low: Number(preferences.zapRangeLow), high: Number(preferences.zapRangeHigh) }
                  : null
              }
              onSetting={choose}
            />
          ) : null}
        </section>

        <QuoteView
          quote={quote.data}
          pending={quote.isPending && !quote.idle}
          updating={quote.isFetching || quote.waiting}
          paused={quote.paused}
          expired={quote.expired}
          refreshAt={quote.refreshAt}
          error={quote.error}
          problem={problem}
          onRetry={() => void quote.refetch()}
          onRefresh={quote.resume}
        />
      </div>

      <footer className="flex shrink-0 flex-col gap-2 border-line border-t p-4">
        {blocked ? <p className="text-center text-meta text-neg">{blocked}</p> : null}
        <Button
          variant="commit"
          size="full"
          disabled={action.disabled}
          aria-busy={'busy' in action}
          onClick={action.run}
        >
          {'busy' in action ? <LoaderCircle aria-hidden className="animate-spin" /> : null}
          {action.label}
        </Button>
      </footer>
      {review ? <ActionDialog spec={review} open onOpenChange={(open) => !open && setReview(null)} /> : null}
      <Dialog open={topUp !== null} onOpenChange={(open) => !open && setTopUp(null)}>
        {topUp ? (
          <DialogContent
            title="Swap"
            description={`Swap for ${pool[topUp].symbol}, to deposit it as typed.`}
            className="max-w-md"
          >
            <SwapPanel
              identity={identity}
              detail={detail}
              draft={{
                pay: null,
                receive: fromPool(pool[topUp], topUp === 'base' ? prices.base || null : prices.quote || null),
                amount: '',
              }}
            />
          </DialogContent>
        ) : null}
      </Dialog>
    </div>
  );
}
