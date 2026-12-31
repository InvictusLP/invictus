'use client';

import type { RegistryToken, TokenLookup } from '@invictus/schemas';
import { ArrowLeft, Check, Search, ShieldAlert } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import { errorCase } from '@/api';
import { Logo } from '@/components/identity/logo';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Skeleton } from '@/components/ui/skeleton';
import { cn } from '@/lib/cn';
import { formatUsdCents } from '@/lib/format';
import { logoSrc } from '@/lib/logos';
import { shownNumber } from '@/lib/measured';
import type { Balances } from '../hooks/use-balances';
import { useTokenList } from '../hooks/use-token-list';
import { isTokenAddress, useTokenLookup } from '../hooks/use-token-lookup';
import { amountText } from '../model/deposit';
import { unusableReason } from '../model/unverified';

/** A token of a swap: what the form shows of it, and its price in US dollars when it is known. */
export type SwapToken = Pick<RegistryToken, 'symbol' | 'name' | 'address' | 'logo' | 'decimals'> & {
  usd: number | null;
};

export const swapTokenOf = (token: RegistryToken): SwapToken => ({
  symbol: token.symbol,
  name: token.name,
  address: token.address,
  logo: token.logo,
  decimals: token.decimals,
  usd: shownNumber(token.priceUsd),
});

/** The same token: by its address, or both the chain's coin. */
export const sameToken = (a: SwapToken, b: SwapToken) =>
  a.address === null || b.address === null ? a.address === b.address && a.symbol === b.symbol : a.address === b.address;

/**
 * The token picker of the swap: the Invictus registry of the pool's chain, searched by name,
 * ticker or address, each token with what the wallet holds of it. It lies over the swap form, with a way back; Escape
 * goes back too. A pasted address of a token off the list is offered too, marked unverified, and is picked only once
 * the user confirms it; one that failed a security check, or was not checked, is not offered.
 */
export function TokenPicker({
  chain,
  balances,
  selected,
  onPick,
  onClose,
}: {
  chain: string;
  balances: Balances;
  /** The token of the side being chosen, marked in the list. */
  selected: SwapToken;
  /** A token picked; `unverified` when the user confirmed a token off the list. */
  onPick: (token: SwapToken, unverified?: boolean) => void;
  onClose: () => void;
}) {
  const id = useId();
  const [text, setText] = useState('');
  const list = useTokenList(chain, text);
  const tokens = list.data?.tokens ?? [];
  const address = text.trim();
  const pasted = isTokenAddress(chain, address) && !list.waiting && !list.isPending && tokens.length === 0;
  const lookup = useTokenLookup(chain, pasted ? address : '');
  useEffect(() => {
    // Heard before the sheet or dialog around the form, so Escape goes back a step and does not close it all.
    const leave = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.stopPropagation();
      onClose();
    };
    window.addEventListener('keydown', leave, true);
    return () => window.removeEventListener('keydown', leave, true);
  }, [onClose]);
  // Focused here and not by `autoFocus`, which takes the focus before the form can note what to give it back to.
  const search = useRef<HTMLInputElement>(null);
  useEffect(() => search.current?.focus(), []);

  return (
    <section aria-label="Select token" className="content-enter absolute inset-0 z-20 flex flex-col bg-panel">
      <header className="flex h-12 shrink-0 items-center gap-2 px-2">
        <Button variant="ghost" size="icon" aria-label="Back to the swap" onClick={onClose}>
          <ArrowLeft aria-hidden />
        </Button>
        <h3 className="font-semibold text-pair text-white">Select token</h3>
      </header>
      <div className="shrink-0 px-4 pb-3">
        <label
          htmlFor={id}
          className="flex h-11 items-center gap-2 rounded-frame bg-well px-3 inset-ring inset-ring-line transition duration-200 ease-ui focus-within:inset-ring-pos/60 hover:inset-ring-line-hover"
        >
          <Search aria-hidden className="size-4 shrink-0 text-fg-dim" />
          <input
            id={id}
            ref={search}
            autoComplete="off"
            spellCheck={false}
            value={text}
            onChange={(event) => setText(event.target.value)}
            placeholder="Name, ticker or address"
            className="h-full w-full min-w-0 bg-transparent text-body text-white outline-none placeholder:text-fg-dim"
          />
        </label>
      </div>
      <div
        role="listbox"
        aria-label="Tokens"
        className={cn(
          'scroll-quiet min-h-0 flex-1 overflow-y-auto overscroll-contain border-line border-t py-1 transition-opacity duration-200',
          (list.waiting || list.isPlaceholderData) && 'opacity-60',
        )}
      >
        {list.isPending ? (
          Array.from({ length: 8 }, (_, index) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: fixed loading placeholders have no identity.
            <div key={index} className="flex h-14 items-center gap-3 px-4">
              <Skeleton className="size-7" />
              <span className="flex flex-col gap-1.5">
                <Skeleton className="h-3 w-16" />
                <Skeleton className="h-2.5 w-24" />
              </span>
            </div>
          ))
        ) : list.isError && tokens.length === 0 ? (
          <div role="alert" className="flex flex-col items-center gap-3 px-6 py-10 text-center">
            <span className="text-fg-soft">{errorCase(list.error).message}</span>
            <Button variant="chip" size="sm" onClick={() => void list.refetch()}>
              Try again
            </Button>
          </div>
        ) : tokens.length === 0 && pasted ? (
          lookup.data ? (
            <UnverifiedToken found={lookup.data} onPick={(token) => onPick(token, true)} />
          ) : lookup.isError ? (
            <p role="alert" className="px-6 py-10 text-center text-fg-soft">
              {errorCase(lookup.error).message}
            </p>
          ) : (
            <p className="px-6 py-10 text-center text-fg-dim">Reading this token</p>
          )
        ) : tokens.length === 0 ? (
          <p className="px-6 py-10 text-center text-fg-dim">No tokens found</p>
        ) : (
          tokens.map((entry) => {
            const token = swapTokenOf(entry);
            const held = balances.of(token.symbol);
            const chosen = sameToken(token, selected);
            const worth = held && held.amount > 0 && token.usd !== null ? held.amount * token.usd : null;
            return (
              <button
                key={token.address ?? `native:${token.symbol}`}
                type="button"
                role="option"
                aria-selected={chosen}
                onClick={() => onPick(token)}
                className="flex h-14 w-full items-center gap-3 px-4 text-left transition-colors duration-200 ease-ui hover:bg-fill-2 aria-selected:bg-fill-1"
              >
                <Logo name={token.symbol} src={logoSrc(token.logo)} size={28} />
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="flex items-center gap-1.5 truncate font-semibold text-white">
                    {token.symbol}
                    {chosen ? <Check aria-label="Selected" className="size-3.5 text-pos" /> : null}
                  </span>
                  <span className="truncate text-fg-dim text-meta">{token.name}</span>
                </span>
                {held && held.amount > 0 ? (
                  <span className="num flex shrink-0 flex-col items-end text-meta">
                    <span className="text-white">{amountText(held.amount)}</span>
                    <span className="text-fg-dim">
                      {worth === null ? '' : (formatUsdCents(worth.toFixed(2)) ?? '')}
                    </span>
                  </span>
                ) : null}
              </button>
            );
          })
        )}
      </div>
    </section>
  );
}

/**
 * A token off the Invictus list, found by its address. The user reads that it is unverified and ticks that they
 * understand before it can be picked; a failed or missing security check leaves only the reason.
 */
function UnverifiedToken({ found, onPick }: { found: TokenLookup; onPick: (token: SwapToken) => void }) {
  const [understood, setUnderstood] = useState(false);
  const tick = useId();
  const { token } = found;
  if (found.tier !== null) return null;
  const unusable = unusableReason(found);
  return (
    <div className="flex flex-col gap-3 px-4 py-3">
      <div className="flex items-center gap-3">
        <Logo name={token.symbol} src={logoSrc(token.logo)} size={28} />
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="truncate font-semibold text-white">{token.symbol}</span>
          <span className="truncate text-fg-dim text-meta">{token.name}</span>
        </span>
        <span className="rounded-tag bg-caution/15 px-1.5 py-0.5 font-semibold text-caps text-caution uppercase">
          Unverified
        </span>
      </div>
      <p role="alert" className="flex gap-2 text-caution text-meta">
        <ShieldAlert aria-hidden className="mt-0.5 size-3.5 shrink-0" />
        {unusable ??
          'This token is not on the Invictus list. Anyone can create a token with any name and logo: check the address with the project before you swap'}
      </p>
      {unusable ? null : (
        <>
          <label htmlFor={tick} className="flex items-start gap-2 text-fg-soft text-meta">
            <Checkbox id={tick} checked={understood} onCheckedChange={(checked) => setUnderstood(checked === true)} />I
            understand this token is unverified and I may lose what I swap for it
          </label>
          <Button
            variant="commit"
            size="full"
            disabled={!understood}
            onClick={() => onPick({ ...token, usd: shownNumber(found.priceUsd) })}
          >
            Use {token.symbol}
          </Button>
        </>
      )}
    </div>
  );
}
