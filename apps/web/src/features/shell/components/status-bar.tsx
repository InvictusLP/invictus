'use client';

import { BookOpen, Fuel, Sparkles } from 'lucide-react';
import { type ReactNode, Suspense, useEffect, useRef, useSyncExternalStore } from 'react';
import { Logo } from '@/components/identity/logo';
import { CHAINS, chainOf } from '@/components/identity/registry';
import { notices } from '@/components/ui/toast';
import { Tooltip } from '@/components/ui/tooltip';
import { openUpdates } from '@/features/announcements/model/seen';
import { useMediaQuery } from '@/hooks/use-media-query';
import { cn } from '@/lib/cn';
import { links } from '@/lib/env';
import { formatPrice, formatUsd } from '@/lib/format';
import { shownValue } from '@/lib/measured';
import { useChainChoice } from '../hooks/use-chain-scope';
import { useFps, useNetworkStatus } from '../hooks/use-network-status';

type Level = 'good' | 'fair' | 'poor';
const TEXT: Record<Level, string> = { good: 'text-pos', fair: 'text-caution', poor: 'text-neg' };
const FILL: Record<Level, string> = { good: 'bg-pos', fair: 'bg-caution', poor: 'bg-neg' };

/** How good a round trip to the API is. The bounds are DESIGN.md 7, Status bar. */
export const pingLevel = (ms: number): Level => (ms <= 150 ? 'good' : ms <= 400 ? 'fair' : 'poor');
const fpsLevel = (fps: number): Level => (fps >= 50 ? 'good' : fps >= 30 ? 'fair' : 'poor');
const BARS = { good: 4, fair: 2, poor: 1 } as const;

/** A swap that costs less than this is not worth a place in the footer. */
const GAS_WORTH_SHOWING_USD = 0.1;
const STABLECOINS = new Set(['USDC', 'USDT', 'USDG', 'DAI']);

function Divider() {
  return <span aria-hidden className="h-3 w-px shrink-0 bg-edge" />;
}

/** A link of the footer that leaves the app: an icon in a 24px square. */
function Outlink({ href, label, children }: { href: string; label: string; children: ReactNode }) {
  return (
    <Tooltip content={label}>
      <a
        href={href}
        target="_blank"
        rel="noreferrer noopener"
        aria-label={`${label}, opens in a new tab`}
        className="inline-flex size-6 items-center justify-center rounded-seg text-fg-soft transition-colors duration-200 ease-ui hover:bg-fill-3 hover:text-white [&_svg]:size-3.5"
      >
        {children}
      </a>
    </Tooltip>
  );
}

/** Four bars of rising height: as many are lit as the round trip is good, in its colour. The time is beside them. */
function Ping({ ms, waiting }: { ms: number | null; waiting: boolean }) {
  const level = ms === null ? null : pingLevel(ms);
  const lit = level ? BARS[level] : 0;
  return (
    <Tooltip content={waiting ? 'Measuring the connection' : ms === null ? 'Connection lost' : `Ping ${ms} ms`}>
      <span className="flex shrink-0 items-center gap-1.5 whitespace-nowrap">
        <span aria-hidden className="flex h-3 items-end gap-0.5">
          {(['h-1', 'h-1.5', 'h-2.5', 'h-3'] as const).map((height, index) => (
            <span
              key={height}
              className={cn('w-0.5 rounded-pill', height, level && index < lit ? FILL[level] : 'bg-fill-5')}
            />
          ))}
        </span>
        <span className={cn(level ? TEXT[level] : 'text-fg-dim')}>
          {/* Before the first answer nothing is known: that is a dash, not "Offline". */}
          {waiting ? '—' : ms === null ? 'Offline' : `${ms} ms`}
          <span className="sr-only"> API round trip</span>
        </span>
      </span>
    </Tooltip>
  );
}

function Fps() {
  const fps = useFps();
  return (
    <Tooltip content="Frames per second">
      <span className="flex items-center gap-1.5">
        <span>FPS</span>
        <span className={cn('w-5 text-right', fps === null ? 'text-fg-dim' : TEXT[fpsLevel(fps)])}>{fps ?? '—'}</span>
      </span>
    </Tooltip>
  );
}

const subscribeNever = () => () => {};

/** Whether a chain of the network status is one the chain selector shows: any of them, with none chosen. */
function useSelectedChain() {
  const [chainId] = useChainChoice();
  const selected = CHAINS.filter((chain) => chainId.includes(chain.id));
  return (slug: string) => selected.length === 0 || selected.some((chain) => chain.id === slug);
}

/** The left of the footer: the price of each native asset. */
function Market() {
  const status = useNetworkStatus(false);
  const shown = useSelectedChain();
  // The first render in the browser repeats what the server sent, which had no answer yet.
  const hydrated = useSyncExternalStore(
    subscribeNever,
    () => true,
    () => false,
  );
  if (!hydrated || status.isPending) return <span className="text-fg-dim">Reading the chains…</span>;
  if (!status.data) return <span className="text-fg-dim">Prices are not available right now</span>;

  // The native assets of the chosen chains, or of all of them. One asset is the native asset of several chains: it is
  // written once, with the logo of the first of them. A dollar stablecoin is left out, since its price says nothing.
  const natives = status.data.chains
    .filter((entry) => shown(entry.chain) && !STABLECOINS.has(entry.native.symbol))
    .filter((entry, index, all) => all.findIndex((other) => other.native.symbol === entry.native.symbol) === index)
    .map((entry) => ({ ...entry.native, chain: chainOf(entry.chain) }));
  return (
    <span className="flex items-center gap-3.5">
      {natives.map((native) => {
        const price = shownValue(native.priceUsd);
        const text = price === null ? null : formatPrice(price);
        return (
          <Tooltip key={native.symbol} content={`${native.symbol} price`}>
            <span className="flex items-center gap-1.5">
              <Logo name={native.symbol} src={native.chain?.logo ?? null} size={14} />
              <span className="text-fg">{text === null ? '—' : `$${text}`}</span>
            </span>
          </Tooltip>
        );
      })}
    </span>
  );
}

/** The right of the footer, immediately before FPS: network fees for the selected chains. */
function Gas() {
  const status = useNetworkStatus(false);
  const shown = useSelectedChain();
  const hydrated = useSyncExternalStore(
    subscribeNever,
    () => true,
    () => false,
  );
  if (!hydrated || status.isPending) return <span className="text-fg-dim">Reading gas…</span>;
  if (!status.data) return <span className="text-fg-dim">Gas unavailable</span>;
  // The fee of each chosen chain, or of every chain with none chosen, the costliest first, and only where a swap
  // costs enough to matter.
  const costly = status.data.chains
    .filter((entry) => shown(entry.chain))
    .flatMap((entry) => {
      const usd = shownValue(entry.gasUsd);
      const chain = chainOf(entry.chain);
      return usd !== null && chain && Number(usd) >= GAS_WORTH_SHOWING_USD ? [{ chain, usd }] : [];
    })
    .sort((a, b) => Number(b.usd) - Number(a.usd));
  return (
    <>
      {costly.length > 0 ? (
        <>
          <Tooltip content="Network fee for one swap">
            <span className="flex items-center gap-3">
              <Fuel aria-hidden className="size-3.5 text-fg-soft" />
              <span className="sr-only">Gas for a swap</span>
              {costly.map(({ chain, usd }) => (
                <span key={chain.id} className="flex items-center gap-1.5">
                  <Logo name={chain.name} src={chain.logo} shape="square" size={12} />
                  <span className="text-fg">{formatUsd(usd)}</span>
                </span>
              ))}
            </span>
          </Tooltip>
          <Divider />
        </>
      ) : null}
    </>
  );
}

/** The gas of a swap and the round trip to the API in one line, for the phone's menu, where the status bar is hidden. */
export function NetworkLine() {
  const status = useNetworkStatus(false);
  return (
    <div className="num flex items-center justify-between gap-3 px-3 font-medium text-fg-label text-meta">
      <span className="scroll-quiet flex min-w-0 items-center gap-3.5 overflow-x-auto">
        <Suspense fallback={null}>
          <Gas />
        </Suspense>
      </span>
      <Ping ms={status.isError ? null : (status.data?.pingMs ?? null)} waiting={status.isPending} />
    </div>
  );
}

/**
 * The footer of the frame (DESIGN.md 7, Status bar). Left: native prices. Right: gas fees, then how this tab is
 * doing (frames a second, and the round trip to the API as signal bars), then the ways to reach the project. Every
 * figure is measured; one that is missing is a dash or a sentence, never a number.
 */
export function StatusBar() {
  const wide = useMediaQuery('(width >= 1024px)');
  const status = useNetworkStatus();
  // Said once when the API stops answering, and once when it is back: not on every failed request.
  const lost = status.isError;
  const wasLost = useRef(false);
  useEffect(() => {
    if (lost && !wasLost.current) notices.connectionLost();
    if (!lost && wasLost.current) notices.connectionBack();
    wasLost.current = lost;
  }, [lost]);
  if (!wide) return <div aria-hidden className="hidden h-8.5 shrink-0 lg:block" />;
  return (
    // On a phone the bar gives its row back to the page; its gas and round trip are in the menu (`NetworkLine`). It
    // stays mounted, so a lost connection is still told.
    <footer className="num hidden h-8.5 shrink-0 items-center lg:flex justify-between gap-6 overflow-x-auto border-line border-t bg-status-bar px-5 font-medium text-fg-label text-meta">
      <div className="hidden shrink-0 items-center gap-3.5 whitespace-nowrap md:flex">
        {/* The chosen chain is read from the URL, which a prerendered page does not have. */}
        <Suspense fallback={null}>
          <Market />
        </Suspense>
      </div>
      <div className="flex w-full shrink-0 items-center justify-between gap-3.5 md:w-auto md:justify-end">
        <Suspense fallback={null}>
          <Gas />
        </Suspense>
        <span className="hidden lg:contents">
          <Fps />
        </span>
        {/* A request that failed is no ping, whatever the one before it measured. */}
        <Ping ms={status.isError ? null : (status.data?.pingMs ?? null)} waiting={status.isPending} />
        <span className="hidden lg:contents">
          <Divider />
        </span>
        <span className="hidden items-center gap-0.5 lg:flex">
          <Tooltip content="What's new">
            <button
              type="button"
              aria-label="What's new"
              onClick={openUpdates}
              className="inline-flex size-6 items-center justify-center rounded-seg text-fg-soft transition-colors duration-200 ease-ui hover:bg-fill-3 hover:text-white [&_svg]:size-3.5"
            >
              <Sparkles aria-hidden strokeWidth={1.8} />
            </button>
          </Tooltip>
          <Outlink href={links.docs} label="Read the docs">
            <BookOpen aria-hidden strokeWidth={1.8} />
          </Outlink>
          <Outlink href={links.discord} label="Get help on Discord">
            {/* A head wearing a headset: the band over it, a cup at each ear, and the microphone at the mouth. */}
            <svg
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden
            >
              <circle cx="12" cy="11" r="5" />
              <path d="M4 12v-1a8 8 0 0 1 16 0v1" />
              <rect x="2.5" y="10.5" width="3" height="5" rx="1.2" fill="currentColor" />
              <rect x="18.5" y="10.5" width="3" height="5" rx="1.2" fill="currentColor" />
              <path d="M20 15.5v1a3 3 0 0 1-3 3h-3" />
              <path d="M7 21.5a5.5 5.5 0 0 1 4-2" />
            </svg>
          </Outlink>
          <Outlink href={links.discord} label="Join our Discord">
            <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden>
              <path d="M20.317 4.3698a19.7913 19.7913 0 00-4.8851-1.5152.0741.0741 0 00-.0785.0371c-.211.3753-.4447.8648-.6083 1.2495-1.8447-.2762-3.68-.2762-5.4868 0-.1636-.3933-.4058-.8742-.6177-1.2495a.077.077 0 00-.0785-.037 19.7363 19.7363 0 00-4.8852 1.515.0699.0699 0 00-.0321.0277C.5334 9.0458-.319 13.5799.0992 18.0578a.0824.0824 0 00.0312.0561c2.0528 1.5076 4.0413 2.4228 5.9929 3.0294a.0777.0777 0 00.0842-.0276c.4616-.6304.8731-1.2952 1.226-1.9942a.076.076 0 00-.0416-.1057c-.6528-.2476-1.2743-.5495-1.8722-.8923a.077.077 0 01-.0076-.1277c.1258-.0943.2517-.1923.3718-.2914a.0743.0743 0 01.0776-.0105c3.9278 1.7933 8.18 1.7933 12.0614 0a.0739.0739 0 01.0785.0095c.1202.099.246.1981.3728.2924a.077.077 0 01-.0066.1276 12.2986 12.2986 0 01-1.873.8914.0766.0766 0 00-.0407.1067c.3604.698.7719 1.3628 1.225 1.9932a.076.076 0 00.0842.0286c1.961-.6067 3.9495-1.5219 6.0023-3.0294a.077.077 0 00.0313-.0552c.5004-5.177-.8382-9.6739-3.5485-13.6604a.061.061 0 00-.0312-.0286zM8.02 15.3312c-1.1825 0-2.1569-1.0857-2.1569-2.419 0-1.3332.9555-2.4189 2.157-2.4189 1.2108 0 2.1757 1.0952 2.1568 2.419 0 1.3332-.9555 2.4189-2.1569 2.4189zm7.9748 0c-1.1825 0-2.1569-1.0857-2.1569-2.419 0-1.3332.9554-2.4189 2.1569-2.4189 1.2108 0 2.1757 1.0952 2.1568 2.419 0 1.3332-.946 2.4189-2.1568 2.4189Z" />
            </svg>
          </Outlink>
          <Outlink href={links.x} label="Follow us on X">
            <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden>
              <path d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z" />
            </svg>
          </Outlink>
        </span>
      </div>
    </footer>
  );
}
