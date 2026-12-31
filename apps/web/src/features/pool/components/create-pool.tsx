'use client';

import { type ChainSlug, divideRatios, formatRatio, isDecimal, parseRatio } from '@invictus/core';
import type { OperationRequest, PoolDetail } from '@invictus/schemas';
import { Check, ChevronDown, Plus, Search } from 'lucide-react';
import { type ReactNode, type RefObject, useId, useRef, useState } from 'react';
import { Logo } from '@/components/identity/logo';
import { CHAINS, chainOf, protocolOf, versionLabel } from '@/components/identity/registry';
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
import { Switch } from '@/components/ui/switch';
import { Tag } from '@/components/ui/tag';
import { ActionDialog, type ActionSpec, useSendSpec } from '@/features/actions/components/action-dialog';
import { useBusy } from '@/features/actions/hooks/use-operations';
import { cn } from '@/lib/cn';
import { formatPrice, shortAddress } from '@/lib/format';
import { logoSrc } from '@/lib/logos';
import { isExact } from '@/lib/measured';
import { typedUnits } from '@/lib/units';
import { useAuth } from '@/providers/auth';
import { usePreferences } from '@/providers/preferences';
import { useBalances } from '../hooks/use-balances';
import { useTokenList } from '../hooks/use-token-list';
import {
  type CreateRecipe,
  CURVES,
  FEE_COLLECTION,
  type FeeOption,
  feeText,
  isAddress,
  MAX_CUSTOM_FEE,
  recipesOf,
} from '../model/create-pool';
import { amountText } from '../model/deposit';
import { CHIP, decimalText, FIELD, FIELD_INPUT, FieldFoot, FieldHead, TokenBadge } from './deposit-fields';
import { type SwapToken, swapTokenOf } from './token-picker';

/** A choice of the form: a tile that is lit when chosen. */
const TILE =
  'flex min-w-0 flex-col items-start gap-0.5 rounded-control bg-well px-3 py-2.5 text-left inset-ring inset-ring-line transition duration-200 ease-ui hover:inset-ring-line-hover aria-pressed:bg-white/8 aria-pressed:inset-ring-white/40';

/** One step of the form: its number and title, and what was chosen in it once it is done. */
function Step({
  index,
  title,
  done,
  children,
  aside,
}: {
  index: number;
  title: string;
  done: boolean;
  children: ReactNode;
  aside?: ReactNode;
}) {
  return (
    <section aria-label={title} className="content-enter flex flex-col gap-3">
      <header className="flex h-6 items-center gap-2.5">
        <span
          className={cn(
            'num flex size-5 shrink-0 items-center justify-center rounded-full text-caps',
            done ? 'bg-white text-ink' : 'bg-fill-3 text-fg-soft inset-ring inset-ring-line',
          )}
        >
          {done ? <Check aria-hidden className="size-3" /> : index}
        </span>
        <h3 className="font-medium text-white">{title}</h3>
        {aside ? <span className="ml-auto">{aside}</span> : null}
      </header>
      {children}
    </section>
  );
}

const sameFee = (a: FeeOption, b: FeeOption | null) => b !== null && a.percent === b.percent && a.spacing === b.spacing;

/**
 * Create pool: a new pool of this pool's base token, made in steps that open one after another.
 * The pair (the base is this token; the quote is chosen), then the protocol and version, then what that version asks
 * for: a fee tier and its tick spacing, a base fee and bin step, a curve, or any fee and spacing with a hook. Then the
 * price it starts at, or the first deposit that sets it, and the options of that version. A pool that already exists
 * is named and links nowhere new. It is sent as an operation of its own kind (`create-pool`).
 */
export function CreatePoolDialog({
  detail,
  open,
  setOpen,
  opener,
}: {
  detail: PoolDetail | undefined;
  open: boolean;
  setOpen: (open: boolean) => void;
  /** The control that opened the form, which takes the focus back when the form or its review closes. */
  opener: RefObject<HTMLElement | null>;
}) {
  const [review, setReview] = useState<ActionSpec | null>(null);
  // Set as the form gives way to its review, which has the focus from then on.
  const reviewing = useRef(false);
  return (
    <>
      <Dialog open={open} onOpenChange={setOpen}>
        {open ? (
          <DialogContent
            title="Create pool"
            description={detail ? `A new pool of ${detail.pool.base.symbol}` : 'A new pool of any token'}
            className="max-w-lg"
            onCloseAutoFocus={(event) => {
              event.preventDefault();
              if (!reviewing.current) opener.current?.focus();
            }}
          >
            <CreatePoolForm
              detail={detail}
              onReview={(spec) => {
                reviewing.current = true;
                setOpen(false);
                setReview(spec);
              }}
              onSent={() => setOpen(false)}
            />
          </DialogContent>
        ) : null}
      </Dialog>
      {review ? (
        <ActionDialog
          spec={review}
          open
          onOpenChange={(next) => {
            if (next) return;
            reviewing.current = false;
            setReview(null);
            requestAnimationFrame(() => opener.current?.focus());
          }}
        />
      ) : null}
    </>
  );
}

/** Where the form starts: the chain, the token the pool is of, the quote it starts at, and the pools there are. */
type Origin = {
  chain: ChainSlug;
  base: SwapToken;
  quote: SwapToken;
  known: readonly (PoolDetail['pool'] | PoolDetail['siblings'][number])[];
  /** Goes back to the choice of the token, when it was chosen in the form. */
  onChange?: () => void;
};

/** A token as an operation's subject: its address, or `native` for the chain's coin. */
const tokenOf = (token: PoolDetail['pool']['base'], usd: number | null): SwapToken => ({
  symbol: token.symbol,
  name: token.name,
  address: token.address,
  logo: token.logo,
  decimals: token.decimals,
  usd,
});

/** The chains Invictus creates pools on, for the choice of the chain from Discover. */
const CREATE_CHAINS = CHAINS.filter((chain) => recipesOf(chain.id).length > 0);

function CreatePoolForm({
  detail,
  onReview,
  onSent,
}: {
  detail: PoolDetail | undefined;
  onReview: (spec: ActionSpec) => void;
  onSent: () => void;
}) {
  if (detail) {
    const { pool } = detail;
    const origin: Origin = {
      chain: pool.identity.chain,
      base: tokenOf(pool.base, isExact(pool.priceUsd) ? Number(pool.priceUsd.value) : null),
      quote: tokenOf(pool.quote, null),
      known: [pool, ...detail.siblings],
    };
    return <CreatePoolSteps origin={origin} onReview={onReview} onSent={onSent} />;
  }
  return <FromAnyToken onReview={onReview} onSent={onSent} />;
}

/**
 * From Discover: the chain, as tiles, and the token first, searched in the Invictus registry by name, ticker
 * or address; then the same steps as from a pool. The pools there are of the token are not known here.
 */
function FromAnyToken({ onReview, onSent }: { onReview: (spec: ActionSpec) => void; onSent: () => void }) {
  const [chain, setChain] = useState(CREATE_CHAINS[0]?.id ?? CHAINS[0].id);
  const [text, setText] = useState('');
  const [base, setBase] = useState<SwapToken | null>(null);
  const found = useTokenList(chain, text);
  const plain = useTokenList(chain, '');
  const quote = (plain.data?.tokens ?? [])
    .filter((token) => token.tier !== 'trusted' && token.symbol !== base?.symbol)
    .map(swapTokenOf)[0];
  if (base && quote)
    return (
      <CreatePoolSteps
        key={`${chain}/${base.address ?? base.symbol}`}
        origin={{ chain, base, quote, known: [], onChange: () => setBase(null) }}
        onReview={onReview}
        onSent={onSent}
      />
    );
  const tokens = (found.data?.tokens ?? []).slice(0, 8);
  const chainName = chainOf(chain)?.name ?? 'this chain';
  return (
    <div className="scroll-quiet flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto overscroll-contain p-5">
      <Step index={1} title="Chain" done>
        {/* Every chain at once as tiles, as the protocols are. */}
        <fieldset aria-label="Chain" className="grid min-w-0 grid-cols-2 gap-2 md:grid-cols-4">
          {CREATE_CHAINS.map((item) => (
            <button
              key={item.id}
              type="button"
              aria-pressed={chain === item.id}
              onClick={() => {
                setChain(item.id);
                setText('');
              }}
              className={cn(TILE, 'flex-row items-center gap-1.5 px-2.5 py-2')}
            >
              <Logo name={item.name} src={item.logo} shape="square" size={14} />
              <span className="truncate font-medium text-meta text-white">{item.name}</span>
            </button>
          ))}
        </fieldset>
      </Step>
      <Step index={2} title="Token" done={false}>
        <div className="flex flex-col gap-3">
          <label className="flex h-9 min-w-0 items-center gap-2 rounded-full bg-well px-3.5 text-fg-dim inset-ring inset-ring-line transition duration-200 ease-ui focus-within:inset-ring-line-hover">
            <Search aria-hidden className="size-4 shrink-0" />
            <span className="sr-only">Search a token</span>
            <input
              autoComplete="off"
              placeholder="Name, ticker or address"
              value={text}
              onChange={(event) => setText(event.target.value)}
              className="h-full w-full min-w-0 bg-transparent text-body text-white outline-none placeholder:text-fg-faint"
            />
          </label>
          <ul aria-label={`Tokens on ${chainName}`} className="flex flex-col gap-1">
            {tokens.map((token) => (
              <li key={token.address ?? token.symbol}>
                <button
                  type="button"
                  onClick={() => setBase(swapTokenOf(token))}
                  className="flex h-11 w-full items-center gap-3 rounded-control px-2 text-left transition-colors duration-200 ease-ui hover:bg-fill-2"
                >
                  <Logo name={token.symbol} src={logoSrc(token.logo)} size={22} />
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span className="truncate font-medium text-white">{token.symbol}</span>
                    <span className="truncate text-fg-dim text-meta">{token.name}</span>
                  </span>
                  {token.address ? (
                    <span className="num text-fg-faint text-meta">{shortAddress(token.address)}</span>
                  ) : null}
                </button>
              </li>
            ))}
            {found.data && tokens.length === 0 ? (
              <li className="px-2 py-3 text-fg-dim text-meta">No token of the registry on {chainName} matches.</li>
            ) : null}
          </ul>
        </div>
      </Step>
    </div>
  );
}

export function CreatePoolSteps({
  origin,
  onReview,
  onSent,
}: {
  origin: Origin;
  onReview: (spec: ActionSpec) => void;
  onSent: () => void;
}) {
  const { chain, base } = origin;
  const chainName = chainOf(chain)?.name ?? 'this chain';
  const auth = useAuth();
  const preferences = usePreferences();
  const sendSpec = useSendSpec();
  const balances = useBalances(chain);
  const sending = useBusy({ type: 'wallet', id: balances.walletId ?? '' }, 'create-pool');
  const recipes = recipesOf(chain);
  const list = useTokenList(chain, '');
  const baseUsd = base.usd;

  // The quote: the chain's own coin and its stable coins, as pools are mostly quoted in them.
  const quotes = (list.data?.tokens ?? [])
    .filter((token) => token.tier !== 'trusted' && token.symbol !== base.symbol)
    .map(swapTokenOf);
  const [quotePick, setQuotePick] = useState<SwapToken | null>(null);
  const quote: SwapToken = quotePick ?? quotes.find((token) => token.symbol === origin.quote.symbol) ?? origin.quote;
  const market = baseUsd !== null && quote.usd !== null && quote.usd > 0 ? baseUsd / quote.usd : null;

  const [recipe, setRecipe] = useState<CreateRecipe | null>(null);
  const [fee, setFee] = useState<FeeOption | null>(null);
  const [more, setMore] = useState(false);
  const [custom, setCustom] = useState(false);
  const [customFee, setCustomFee] = useState('');
  const [customSpacing, setCustomSpacing] = useState('');
  const [binStep, setBinStep] = useState<number | null>(null);
  const [curve, setCurve] = useState<(typeof CURVES)[number]['id'] | null>(null);
  const [price, setPrice] = useState('');
  const [baseAmount, setBaseAmount] = useState('');
  const [quoteAmount, setQuoteAmount] = useState('');
  const [hook, setHook] = useState('');
  const [dynamic, setDynamic] = useState(false);
  const [collect, setCollect] = useState<(typeof FEE_COLLECTION)[number]['id']>('both');
  const [start, setStart] = useState<'now' | 'later'>('now');
  const [startAt, setStartAt] = useState('');
  const priceId = useId();
  const hookId = useId();
  const startId = useId();

  const choose = (next: CreateRecipe) => {
    setRecipe(next);
    setFee(next.fees.length === 1 && !next.binSteps && !next.custom ? (next.fees[0] ?? null) : null);
    setMore(false);
    setCustom(false);
    setBinStep(null);
    setCurve(null);
    setHook('');
    setDynamic(false);
  };

  // What the chosen version asks for, as one fee: a tier, a typed fee and spacing, a base fee and bin step, a curve.
  const typedFee = Number(customFee);
  const typedSpacing = Number(customSpacing);
  const chosenFee: FeeOption | null = !recipe
    ? null
    : recipe.curve
      ? curve
        ? { percent: CURVES.find((item) => item.id === curve)?.percent ?? 0.3 }
        : null
      : custom
        ? typedFee >= 0 &&
          typedFee <= MAX_CUSTOM_FEE &&
          customFee !== '' &&
          Number.isInteger(typedSpacing) &&
          typedSpacing >= 1 &&
          typedSpacing <= (recipe.custom?.maxSpacing ?? 1)
          ? { percent: typedFee, spacing: typedSpacing }
          : null
        : recipe.binSteps
          ? fee && binStep !== null
            ? { percent: fee.percent, spacing: binStep }
            : null
          : fee;
  const feeDone = chosenFee !== null;

  // The price it starts at: typed, or what the first deposit's two amounts make it.
  const deposit = Number(baseAmount) > 0 && Number(quoteAmount) > 0 ? Number(quoteAmount) / Number(baseAmount) : null;
  const startPrice = recipe?.priceByDeposit ? deposit : Number(price) > 0 ? Number(price) : null;
  const away = startPrice !== null && market !== null ? (startPrice / market - 1) * 100 : null;
  const seeded = !recipe?.seed || Number(baseAmount) > 0;
  const hookOk = hook === '' || isAddress(hook);
  const startOk = start === 'now' || (startAt !== '' && new Date(startAt).getTime() > Date.now());

  // A pool of the same pair, version, fee and spacing is the one there already is: there can be only one.
  const existing =
    recipe && chosenFee
      ? origin.known.find(
          (item) =>
            item.quote.symbol === quote.symbol &&
            item.identity.protocol === recipe.protocol &&
            item.identity.variant === recipe.variant &&
            isExact(item.feePercent) &&
            Number(item.feePercent.value) === chosenFee.percent &&
            (chosenFee.spacing === undefined || item.spacing?.value === chosenFee.spacing) &&
            !hook,
        )
      : undefined;

  const name = recipe ? `${protocolOf(recipe.protocol)?.name ?? recipe.protocol} ${versionLabel(recipe.variant)}` : '';
  const pair = `${base.symbol}/${quote.symbol}`;
  const spacingWord = recipe?.shape === 'bins' ? 'bin step' : 'tick spacing';
  const feeLine = chosenFee
    ? `${recipe?.curve ? `${CURVES.find((item) => item.id === curve)?.label} · ` : ''}${feeText(chosenFee.percent)}${
        chosenFee.spacing !== undefined ? ` · ${spacingWord} ${chosenFee.spacing}` : ''
      }${dynamic ? ' · dynamic' : ''}`
    : '';
  const priceLine =
    startPrice !== null ? `1 ${base.symbol} = ${formatPrice(String(startPrice)) ?? startPrice} ${quote.symbol}` : '';

  /**
   * The pool as the contract creates it. Null with the reason when it cannot carry what was chosen: the API has no
   * field yet for a curve, a fee collection token, a later start or a dynamic fee, so those are not sent at all.
   */
  const requestOf = (): { request: OperationRequest } | { problem: string } => {
    if (!recipe || !chosenFee || startPrice === null) return { problem: 'Choose a version, a fee and a price' };
    if (recipe.curve || dynamic || (recipe.feeCollection && collect !== 'both') || start !== 'now')
      return { problem: 'This choice of the version is not in the API yet' };
    if (!balances.walletId) return { problem: 'There is no wallet of this chain to create the pool from' };
    const amountBase = typedUnits(baseAmount, base.decimals);
    const amountQuote = typedUnits(quoteAmount, quote.decimals);
    if (amountBase === null || amountQuote === null) return { problem: 'An amount is digits with one point' };
    const startPriceText = recipe.priceByDeposit
      ? isDecimal(baseAmount) && isDecimal(quoteAmount) && Number(baseAmount) > 0
        ? formatRatio(divideRatios(parseRatio(quoteAmount), parseRatio(baseAmount)), 18, 'toward-zero')
        : null
      : isDecimal(price.trim())
        ? price.trim()
        : null;
    if (startPriceText === null) return { problem: 'The starting price is not a price' };
    const spacing = chosenFee.spacing;
    return {
      request: {
        kind: 'create-pool',
        pool: { chain, protocol: recipe.protocol, variant: recipe.variant },
        wallet: balances.walletId,
        base: base.address ?? 'native',
        quote: quote.address ?? 'native',
        fee: {
          feePercent: String(chosenFee.percent),
          ...(spacing === undefined ? {} : recipe.shape === 'bins' ? { binStep: spacing } : { spacing }),
        },
        // In the quote token per base, the unit the pool is initialized in (contracts #62): the price typed, or the
        // exact ratio of the first deposit's two amounts.
        startPrice: startPriceText,
        hook: hook === '' ? null : hook,
        amountBase,
        amountQuote,
      },
    };
  };

  const send = () => {
    if (!recipe || !chosenFee || startPrice === null) return;
    const made = requestOf();
    if ('problem' in made) return;
    const spec: ActionSpec = {
      title: `Create ${pair}`,
      fields: () => [],
      rows: () => [
        { label: 'Pool', value: `${pair} on ${name}` },
        { label: 'Fee', value: feeLine },
        { label: 'Starting price', value: priceLine },
        ...(recipe.priceByDeposit || recipe.seed
          ? [
              {
                label: 'First deposit',
                value: `${baseAmount} ${base.symbol} + ${amountText(Number(quoteAmount) || Number(baseAmount) * startPrice)} ${quote.symbol}`,
              },
            ]
          : []),
        ...(hook ? [{ label: 'Hook', value: hook }] : []),
        ...(recipe.feeCollection
          ? [{ label: 'Fees collected in', value: FEE_COLLECTION.find((item) => item.id === collect)?.label ?? '' }]
          : []),
        ...(recipe.startTime
          ? [{ label: 'Trading opens', value: start === 'now' ? 'At once' : new Date(startAt).toLocaleString() }]
          : []),
        {
          label: 'Liquidity',
          value:
            recipe.priceByDeposit || recipe.seed
              ? 'Your first deposit; trading starts once it lands'
              : 'Empty until someone deposits; trading starts then',
        },
      ],
      commit: () => 'Create pool',
      progress: () => `Creating ${pair} on ${name}`,
      done: () => `${pair} created on ${name}`,
      operation: () => made.request,
    };
    if (preferences.confirmTransactions) return onReview(spec);
    void sendSpec(spec).then((sent) => {
      if (sent !== null) onSent();
    });
  };

  const request = requestOf();
  const action = sending
    ? { label: sending.progress, disabled: true }
    : auth.status === 'signed-out'
      ? { label: 'Sign in to create a pool', disabled: false, run: auth.signIn }
      : !recipe
        ? { label: 'Choose a protocol', disabled: true }
        : !feeDone
          ? {
              label: recipe.curve
                ? 'Choose a curve'
                : custom && typedFee > MAX_CUSTOM_FEE
                  ? `Set a fee of at most ${MAX_CUSTOM_FEE}%`
                  : 'Choose a fee',
              disabled: true,
            }
          : existing
            ? { label: 'This pool exists', disabled: true }
            : !hookOk
              ? { label: 'Enter a valid hook address', disabled: true }
              : startPrice === null
                ? {
                    label: recipe.priceByDeposit ? 'Enter the first deposit' : 'Enter a starting price',
                    disabled: true,
                  }
                : !seeded
                  ? { label: `Enter an amount of ${base.symbol}`, disabled: true }
                  : !startOk
                    ? { label: 'Choose a start time later than now', disabled: true }
                    : 'problem' in request
                      ? { label: request.problem, disabled: true }
                      : { label: 'Create pool', disabled: false, run: send };

  if (recipes.length === 0)
    return <p className="p-6 text-fg-soft">Invictus does not create pools on {chainName} yet.</p>;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="scroll-quiet flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto overscroll-contain p-5">
        <Step index={1} title="Pair" done>
          <div className="flex items-center gap-2">
            {origin.onChange ? (
              <TokenBadge token={base} aria-label={`${base.symbol}. Choose another token`} onClick={origin.onChange} />
            ) : (
              <TokenBadge token={base} />
            )}
            <span className="text-fg-faint">/</span>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <TokenBadge
                  token={quote}
                  aria-label={`Quoted in ${quote.symbol}. Choose another token`}
                  onClick={() => {}}
                />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start" className="w-56">
                <DropdownMenuLabel>Quote token</DropdownMenuLabel>
                <DropdownMenuRadioGroup
                  value={quote.symbol}
                  onValueChange={(symbol) => setQuotePick(quotes.find((token) => token.symbol === symbol) ?? null)}
                >
                  {quotes.map((token) => (
                    <DropdownMenuRadioItem key={token.symbol} value={token.symbol}>
                      <Logo name={token.symbol} src={logoSrc(token.logo)} size={16} />
                      <span className="flex-1">{token.symbol}</span>
                      <span className="text-fg-dim text-meta">{token.name}</span>
                    </DropdownMenuRadioItem>
                  ))}
                </DropdownMenuRadioGroup>
              </DropdownMenuContent>
            </DropdownMenu>
            <span className="ml-auto flex items-center gap-1.5 text-fg-dim text-meta">
              <Logo name={chainName} src={chainOf(chain)?.logo ?? null} shape="square" size={14} />
              {chainName}
            </span>
          </div>
        </Step>

        <Step index={2} title="Protocol" done={recipe !== null}>
          <div className="grid grid-cols-2 gap-2">
            {recipes.map((item) => {
              const info = protocolOf(item.protocol);
              return (
                <button
                  key={`${item.protocol}/${item.variant}`}
                  type="button"
                  aria-pressed={recipe === item}
                  onClick={() => choose(item)}
                  className={TILE}
                >
                  <span className="flex w-full items-center gap-1.5">
                    <Logo name={info?.name ?? item.protocol} src={info?.logo ?? null} size={14} />
                    <span className="truncate font-medium text-white">{info?.name ?? item.protocol}</span>
                    <Tag className="ml-auto">{versionLabel(item.variant)}</Tag>
                  </span>
                  <span className="text-fg-dim text-meta">{item.blurb}</span>
                </button>
              );
            })}
          </div>
        </Step>

        {recipe ? (
          <Step
            index={3}
            title={recipe.curve ? 'Curve' : recipe.shape === 'bins' ? 'Base fee and bin step' : 'Fee'}
            done={feeDone}
            aside={
              recipe.moreFees && !custom ? (
                <button
                  type="button"
                  onClick={() => setMore((value) => !value)}
                  className="flex items-center gap-1 text-fg-dim text-meta transition-colors hover:text-white"
                >
                  {more ? 'Fewer tiers' : 'More tiers'}
                  <ChevronDown aria-hidden className={cn('size-3.5 transition-transform', more && 'rotate-180')} />
                </button>
              ) : null
            }
          >
            {recipe.curve ? (
              <div className="grid grid-cols-2 gap-2">
                {CURVES.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    aria-pressed={curve === item.id}
                    onClick={() => setCurve(item.id)}
                    className={TILE}
                  >
                    <span className="flex w-full items-center justify-between font-medium text-white">
                      {item.label}
                      <span className="num text-fg-soft text-meta">{feeText(item.percent)}</span>
                    </span>
                    <span className="text-fg-dim text-meta">{item.hint}</span>
                  </button>
                ))}
              </div>
            ) : (
              <>
                <div className="grid grid-cols-4 gap-2">
                  {[...recipe.fees, ...(more ? (recipe.moreFees ?? []) : [])].map((item) => (
                    <button
                      key={`${item.percent}/${item.spacing ?? ''}`}
                      type="button"
                      aria-pressed={!custom && sameFee(item, fee)}
                      onClick={() => {
                        setCustom(false);
                        setFee(item);
                        setBinStep(null);
                      }}
                      className={cn(TILE, 'items-center')}
                    >
                      <span className="num font-semibold text-white">{feeText(item.percent)}</span>
                      <span className="num text-caps text-fg-dim">
                        {item.spacing !== undefined
                          ? `tick ${item.spacing}`
                          : recipe.shape === 'bins'
                            ? 'base fee'
                            : 'fee'}
                      </span>
                    </button>
                  ))}
                  {recipe.custom ? (
                    <button
                      type="button"
                      aria-pressed={custom}
                      onClick={() => setCustom(true)}
                      className={cn(TILE, 'items-center')}
                    >
                      <span className="font-semibold text-white">Custom</span>
                      <span className="num text-caps text-fg-dim">up to {MAX_CUSTOM_FEE}%</span>
                    </button>
                  ) : null}
                </div>
                {custom && recipe.custom ? (
                  <div className="content-enter grid grid-cols-2 gap-2">
                    <label className={cn(FIELD, 'gap-1 px-3 py-2.5')}>
                      <span className="text-fg-dim text-meta">
                        {recipe.shape === 'bins' ? 'Base fee' : 'Fee'}, 0 to {MAX_CUSTOM_FEE}%
                      </span>
                      <span className="flex items-center gap-1">
                        <input
                          inputMode="decimal"
                          value={customFee}
                          onChange={(event) => setCustomFee(decimalText(event.target.value).slice(0, 7))}
                          placeholder="0.3"
                          className="num h-7 w-full min-w-0 bg-transparent font-semibold text-num text-white outline-none placeholder:text-fg-faint"
                        />
                        <span className="text-fg-dim">%</span>
                      </span>
                      {typedFee > MAX_CUSTOM_FEE ? (
                        <span className="text-meta text-neg">At most {MAX_CUSTOM_FEE}%</span>
                      ) : null}
                    </label>
                    <label className={cn(FIELD, 'gap-1 px-3 py-2.5')}>
                      <span className="text-fg-dim text-meta">
                        {recipe.shape === 'bins' ? 'Bin step' : 'Tick spacing'}, 1 to {recipe.custom.maxSpacing}
                      </span>
                      <input
                        inputMode="numeric"
                        value={customSpacing}
                        onChange={(event) => setCustomSpacing(event.target.value.replace(/\D/g, '').slice(0, 5))}
                        placeholder={recipe.shape === 'bins' ? '25' : '60'}
                        className="num h-7 w-full min-w-0 bg-transparent font-semibold text-num text-white outline-none placeholder:text-fg-faint"
                      />
                    </label>
                  </div>
                ) : null}
                {recipe.binSteps && fee && !custom ? (
                  <div className="content-enter flex flex-col gap-2">
                    <span className="text-fg-dim text-meta">Bin step, the price between two bins</span>
                    <div className="flex flex-wrap gap-1.5">
                      {recipe.binSteps(fee.percent).map((step) => (
                        <button
                          key={step}
                          type="button"
                          aria-pressed={binStep === step}
                          onClick={() => setBinStep(step)}
                          className={cn(CHIP, 'h-7 px-3 aria-pressed:bg-white/10 aria-pressed:text-white')}
                        >
                          {step} · {feeText(step / 100)}
                        </button>
                      ))}
                    </div>
                  </div>
                ) : null}
              </>
            )}
          </Step>
        ) : null}

        {recipe && feeDone ? (
          <Step
            index={4}
            title={recipe.priceByDeposit ? 'First deposit' : 'Starting price'}
            done={startPrice !== null && seeded}
          >
            {recipe.priceByDeposit ? (
              <div className="flex flex-col gap-2">
                {(
                  [
                    [base, baseAmount, setBaseAmount],
                    [quote, quoteAmount, setQuoteAmount],
                  ] as const
                ).map(([token, value, set]) => (
                  <div key={token.symbol} className={cn(FIELD, 'flex-row items-center gap-3 py-2')}>
                    <input
                      aria-label={`Amount of ${token.symbol}`}
                      inputMode="decimal"
                      value={value}
                      onChange={(event) => set(decimalText(event.target.value))}
                      placeholder="0.0"
                      className={FIELD_INPUT}
                    />
                    <TokenBadge token={token} />
                  </div>
                ))}
                <p className="text-fg-dim text-meta">
                  The pool starts at the ratio of the two amounts{priceLine ? `: ${priceLine}` : ''}.
                </p>
              </div>
            ) : (
              <div className="flex flex-col gap-1.5">
                <FieldHead label={`Price of 1 ${base.symbol}, in ${quote.symbol}`} htmlFor={priceId}>
                  {market !== null ? (
                    <button
                      type="button"
                      onClick={() => setPrice(String(Number(market.toPrecision(6))))}
                      className={CHIP}
                    >
                      Market {formatPrice(String(market)) ?? ''}
                    </button>
                  ) : null}
                </FieldHead>
                <div className={FIELD}>
                  <div className="flex items-center gap-3">
                    <input
                      id={priceId}
                      inputMode="decimal"
                      value={price}
                      onChange={(event) => setPrice(decimalText(event.target.value))}
                      placeholder="0.0"
                      className={FIELD_INPUT}
                    />
                    <TokenBadge token={quote} />
                  </div>
                  <FieldFoot>
                    {away === null ? (
                      'An empty pool trades at once at this price: start it at the market'
                    ) : (
                      <span className={cn(Math.abs(away) > 5 ? 'text-caution' : 'text-fg-dim')}>
                        <span className="num">
                          {away >= 0 ? '+' : ''}
                          {away.toFixed(1)}%
                        </span>{' '}
                        from the market{Math.abs(away) > 5 ? ', arbitrage will take the difference' : ''}
                      </span>
                    )}
                  </FieldFoot>
                </div>
                {recipe.seed ? (
                  <div className={cn(FIELD, 'mt-1 flex-row items-center gap-3 py-2')}>
                    <input
                      aria-label={`Amount of ${base.symbol} to deposit`}
                      inputMode="decimal"
                      value={baseAmount}
                      onChange={(event) => setBaseAmount(decimalText(event.target.value))}
                      placeholder="0.0"
                      className={FIELD_INPUT}
                    />
                    <TokenBadge token={base} />
                  </div>
                ) : null}
                {recipe.seed && startPrice !== null && Number(baseAmount) > 0 ? (
                  <p className="text-fg-dim text-meta">
                    With{' '}
                    <span className="num text-fg">
                      {amountText(Number(baseAmount) * startPrice)} {quote.symbol}
                    </span>{' '}
                    at that price.
                  </p>
                ) : null}
              </div>
            )}
          </Step>
        ) : null}

        {recipe && feeDone && (recipe.hooks || recipe.feeCollection || recipe.startTime) ? (
          <Step index={5} title="Options" done={hookOk && startOk}>
            <div className="flex flex-col gap-3">
              {recipe.hooks ? (
                <>
                  <label htmlFor={hookId} className={cn(FIELD, 'gap-1 px-3 py-2.5')}>
                    <span className="text-fg-dim text-meta">Hook contract, optional</span>
                    <input
                      id={hookId}
                      value={hook}
                      onChange={(event) => {
                        setHook(event.target.value.trim().slice(0, 42));
                        if (!event.target.value) setDynamic(false);
                      }}
                      placeholder="0x…"
                      spellCheck={false}
                      className="num h-7 w-full min-w-0 bg-transparent text-meta text-white outline-none placeholder:text-fg-faint"
                    />
                    {!hookOk ? <span className="text-meta text-neg">Not an address</span> : null}
                  </label>
                  <div className="flex items-center justify-between gap-3">
                    <span className="flex flex-col">
                      <span className="text-fg">Dynamic fee</span>
                      <span className="text-fg-dim text-meta">Set by the hook on every swap; needs a hook</span>
                    </span>
                    <Switch
                      aria-label="Dynamic fee"
                      checked={dynamic}
                      disabled={!isAddress(hook)}
                      onCheckedChange={setDynamic}
                    />
                  </div>
                </>
              ) : null}
              {recipe.feeCollection ? (
                <div className="flex items-center justify-between gap-3">
                  <span className="text-fg">Collect fees in</span>
                  <Segmented
                    aria-label="Collect fees in"
                    value={collect}
                    onValueChange={setCollect}
                    options={FEE_COLLECTION.map((item) => ({ value: item.id, label: item.label }))}
                  />
                </div>
              ) : null}
              {recipe.startTime ? (
                <div className="flex flex-col gap-2">
                  <div className="flex items-center justify-between gap-3">
                    <span className="text-fg">Trading opens</span>
                    <Segmented
                      aria-label="Trading opens"
                      value={start}
                      onValueChange={setStart}
                      options={[
                        { value: 'now', label: 'Now' },
                        { value: 'later', label: 'Later' },
                      ]}
                    />
                  </div>
                  {start === 'later' ? (
                    <label htmlFor={startId} className={cn(FIELD, 'content-enter gap-1 px-3 py-2.5')}>
                      <span className="text-fg-dim text-meta">Opens at, your time</span>
                      <input
                        id={startId}
                        type="datetime-local"
                        value={startAt}
                        onChange={(event) => setStartAt(event.target.value)}
                        className="num h-7 w-full bg-transparent text-white outline-none"
                      />
                    </label>
                  ) : null}
                </div>
              ) : null}
            </div>
          </Step>
        ) : null}
      </div>

      <footer className="flex shrink-0 flex-col gap-3 border-line border-t p-4">
        {recipe && chosenFee ? (
          <div className="flex items-center justify-between gap-3 text-meta">
            <span className="truncate text-fg-soft">
              {pair} · {name}
            </span>
            <span className="num shrink-0 text-fg-dim">{feeLine}</span>
          </div>
        ) : null}
        {existing ? (
          <p className="rounded-control bg-fill-2 px-3 py-2 text-fg-soft text-meta">
            {pair} on {name} at {feeText(chosenFee?.percent ?? 0)} already exists. Choose another fee or protocol.
          </p>
        ) : null}
        <Button
          variant="commit"
          size="full"
          disabled={action.disabled}
          onClick={'run' in action ? action.run : undefined}
        >
          {action.label === 'Create pool' ? <Plus aria-hidden /> : null}
          {action.label}
        </Button>
      </footer>
    </div>
  );
}
