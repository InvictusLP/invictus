'use client';

import { Check, Copy, ExternalLink, FishingHook } from 'lucide-react';
import type { Route } from 'next';
import Link from 'next/link';
import type { ReactNode } from 'react';
import { HoverCard } from '@/components/ui/hover-card';
import { Tag } from '@/components/ui/tag';
import { Tooltip } from '@/components/ui/tooltip';
import { useCopied } from '@/hooks';
import { cn } from '@/lib/cn';
import { copyText } from '@/lib/copy';
import { shortAddress } from '@/lib/format';
import { usePreferences } from '@/providers/preferences';
import { Logo } from './logo';
import {
  chainOf,
  explorerOf,
  launchpadLogo,
  launchpadUrl,
  protocolOf,
  protocolPoolUrl,
  versionLabel,
} from './registry';

type TokenRef = { symbol: string; logo: string | null; address: string | null };

type PoolCellProps = {
  base: TokenRef;
  quote: TokenRef;
  /** The chain by its slug, for example `base`. */
  chain: string;
  /** The protocol and the version of a pool identity, for example `uniswap` and `v3`. */
  protocol: string;
  version: string;
  /** The pool's own key on its chain: its address or account, or the id of a pool that has no address. */
  poolKey: { kind: 'address' | 'id' | 'account'; value: string };
  /** The fee as text, for example `0.30%`. */
  fee: string;
  /** The tick spacing or the bin step, when the pool has one. */
  spacing?: { label: string; value: number } | null;
  launchpad?: { id: string; name: string } | null;
  /** The address of the pool's hook contract, when it has one. */
  hook?: string | null;
  /** Labels about the pool's mechanics, after the version on the second line: its fee mode. */
  tags?: ReactNode;
  /** Labels about the token and the pool's age, beside the pair on the first line. */
  badges?: ReactNode;
  /** The pool's page. When given, the whole row around the cell (the nearest positioned ancestor) opens it. */
  href?: Route;
  /**
   * Display only: the same cell with nothing in it that can be pressed, for a place where the row itself is the one
   * control, such as a search result.
   */
  plain?: boolean;
  wrap?: boolean;
};

/** A token's symbol. Clicking it copies the token's address; a native asset has none and is plain text. */
function TokenName({ token, strong, wrap }: { token: TokenRef; strong?: boolean; wrap: boolean }) {
  const { copied, run } = useCopied(() => (token.address ? copyText(token.address) : Promise.resolve(false)));
  // A name is text from a chain: `bdi` keeps its direction marks from reordering what is beside it.
  const symbol = token.symbol.trim() || 'Unnamed';
  const letters = wrap && symbol.length > 9 ? Array.from(new Intl.Segmenter().segment(symbol), (s) => s.segment) : null;
  const name =
    letters && letters.length > 9 ? (
      <bdi className="inline-flex min-w-0" title={token.address ? undefined : symbol}>
        <span className="truncate">{letters.slice(0, -4).join('')}</span>
        <span className="shrink-0">{letters.slice(-4).join('')}</span>
      </bdi>
    ) : (
      <bdi>{symbol}</bdi>
    );
  const tone = strong ? 'font-semibold text-white' : 'font-medium text-fg-dim';
  const label = wrap ? 'inline-flex max-w-full wrap-anywhere text-left' : 'min-w-0 truncate';
  if (!token.address) return <span className={`${label} ${tone}`}>{name}</span>;
  const address = token.address;
  return (
    <Tooltip
      content={
        wrap ? (
          <>
            <bdi className="block">{symbol}</bdi>
            {copied ? 'Address copied' : 'Copy address'} · <span className="num">{shortAddress(address)}</span>
          </>
        ) : (
          `Copy ${token.symbol.trim() || 'token'} ${shortAddress(address)}`
        )
      }
    >
      <button
        type="button"
        aria-label={wrap ? symbol : undefined}
        onClick={() => void run()}
        className={cn(
          'relative z-20 inline-flex items-center gap-1 rounded-tag decoration-fg-faint decoration-dotted underline-offset-4 transition-colors duration-200 ease-ui hover:text-white hover:underline',
          label,
          tone,
          wrap && 'min-h-6 min-w-6',
          wrap && copied && 'text-pos hover:text-pos',
        )}
      >
        {name}
        {/* Copied: a green check beside the name for a moment, where the user is looking. */}
        {copied && !wrap ? <Check aria-label="Copied" className="size-3 shrink-0 text-pos" /> : null}
      </button>
    </Tooltip>
  );
}

const action =
  'inline-flex size-7 items-center justify-center rounded-seg text-fg-soft transition-colors duration-200 ease-ui hover:bg-fill-4 hover:text-white';

/** The hook mark. Its card says what a hook is and gives the contract, to copy or to open on the chosen explorer. */
function HookMark({ address, chainId }: { address: string; chainId: string | undefined }) {
  const { explorers } = usePreferences();
  const { copied, run } = useCopied(() => copyText(address));
  const explorer = chainId ? explorerOf(chainId, explorers[chainId]) : undefined;
  return (
    <HoverCard
      align="start"
      className="w-72"
      content={
        <div className="flex flex-col gap-2.5">
          <span className="flex items-center gap-2 font-semibold text-white">
            <FishingHook aria-hidden className="size-4 text-caution" />
            Custom hook
          </span>
          <p className="text-fg-soft text-meta">
            This pool runs extra contract code on every swap and deposit. It can change fees or block an action, so
            check it before you add liquidity.
          </p>
          <div className="flex items-center justify-between gap-3 rounded-control bg-fill-3 py-1 pr-1 pl-3">
            <span className="num min-w-0 truncate text-white">{shortAddress(address)}</span>
            <span className="flex shrink-0 items-center gap-0.5">
              <Tooltip content="Copy hook address">
                <button type="button" aria-label="Copy hook address" onClick={() => void run()} className={action}>
                  {copied ? (
                    <Check aria-label="Copied" className="size-3.5 text-pos" />
                  ) : (
                    <Copy aria-hidden className="size-3.5" />
                  )}
                </button>
              </Tooltip>
              {explorer ? (
                <Tooltip content={`View on ${explorer.name}`}>
                  <a
                    href={explorer.contract(address)}
                    target="_blank"
                    rel="noreferrer noopener"
                    aria-label={`View hook on ${explorer.name}, opens in a new tab`}
                    className={action}
                  >
                    <ExternalLink aria-hidden className="size-3.5" />
                  </a>
                </Tooltip>
              ) : null}
            </span>
          </div>
        </div>
      }
    >
      <button
        type="button"
        aria-label="Custom hook: details"
        className="relative z-20 inline-flex size-4 shrink-0 items-center justify-center rounded-full bg-caution/10 inset-ring inset-ring-caution/70 transition-colors duration-200 ease-ui hover:bg-caution/25"
      >
        <FishingHook aria-hidden className="size-2.5 text-caution" />
      </button>
    </HoverCard>
  );
}

/** A logo that leaves for the site it stands for, in a new tab, or the plain logo when no site is known. */
function SiteLogo({
  name,
  logo,
  size,
  href,
}: {
  name: string;
  logo: string | null;
  size: 14 | 16;
  href: string | undefined;
}) {
  if (!href)
    return (
      <Tooltip content={name}>
        <span className="relative z-20 inline-flex shrink-0">
          <Logo name={name} src={logo} size={size} />
        </span>
      </Tooltip>
    );
  return (
    <Tooltip content={`View on ${name}`}>
      <a
        href={href}
        target="_blank"
        rel="noreferrer noopener"
        aria-label={`View on ${name}, opens in a new tab`}
        className="relative z-20 inline-flex shrink-0 rounded-full transition-opacity duration-200 ease-ui hover:opacity-75"
      >
        <Logo name={name} src={logo} size={size} />
      </a>
    </Tooltip>
  );
}

const POOL_KEY_NAME = { address: 'pool address', account: 'pool address', id: 'pool id' } as const;

/**
 * The cell that identifies a pool in every table and header (DESIGN.md 7, Pool cell). The labels are shared between
 * its two lines, so neither runs far to the right. First line, about the token and the pool as a whole: the pair, where
 * the token was launched, whether the pool has a hook, then its badges. Second line, about how the pool works: the
 * protocol's logo, the fee and the spacing, then the version and its tags. Clicking the logos copies the pool's key,
 * and clicking a symbol copies that token's address.
 */
export function PoolCell(props: PoolCellProps) {
  const { base, quote, chain, protocol, version, poolKey, fee, spacing, launchpad, hook, tags, badges, href } = props;
  const wrap = props.wrap ?? false;
  const chainInfo = chainOf(chain);
  const protocolInfo = protocolOf(protocol);
  const pairName = `${base.symbol.trim() || 'Unnamed'} / ${quote.symbol.trim() || 'Unnamed'}`;
  const keyName = POOL_KEY_NAME[poolKey.kind];
  const logos = useCopied(() => copyText(poolKey.value, poolKey.kind === 'id' ? 'Pool ID' : 'Address'));
  // On a phone the parts of a cell stand closer, so the last label of the longest line is not cut.
  const row = cn('flex w-full min-w-0 items-center gap-3.5', wrap ? 'flex-wrap gap-x-2.5 gap-y-2' : 'max-md:gap-2.5');
  const labels = cn('flex min-w-0 flex-1 flex-col gap-1', wrap && 'basis-32');
  const firstLine = cn('flex min-w-0 items-center gap-1.5', wrap ? 'flex-wrap' : 'max-md:gap-1');
  const secondLine = cn(
    'num flex items-center font-medium text-fg-soft text-meta',
    wrap ? 'flex-wrap gap-1' : 'gap-1.5 overflow-hidden max-md:gap-1',
  );
  const pair = (
    <span
      className={cn(
        'flex min-w-0 items-center gap-1.5 text-pair',
        wrap ? 'max-w-full flex-wrap gap-x-1 gap-y-0 wrap-anywhere' : props.plain ? 'truncate' : 'max-w-56',
      )}
    >
      {props.plain ? (
        <bdi className="font-semibold text-white">{base.symbol.trim() || 'Unnamed'}</bdi>
      ) : (
        <TokenName token={base} strong wrap={wrap} />
      )}
      <span className={wrap ? 'inline-flex max-w-full items-baseline gap-1' : 'contents'}>
        <span aria-hidden={!wrap || !props.plain} className="font-medium text-fg-faint">
          /
        </span>
        {props.plain ? (
          <bdi className="font-medium text-fg-dim">{quote.symbol.trim() || 'Unnamed'}</bdi>
        ) : (
          <TokenName token={quote} wrap={wrap} />
        )}
      </span>
    </span>
  );
  const feeLine = (
    <>
      {fee}
      {spacing ? (
        <>
          <span aria-hidden className={cn('text-fg-faint', !wrap && 'max-md:-mx-1')}>
            {' · '}
          </span>
          <span className="sr-only">, {spacing.label.toLowerCase()} </span>
          {spacing.value}
        </>
      ) : null}
    </>
  );
  if (props.plain)
    return (
      <div className={row}>
        <span aria-hidden={wrap} className="relative flex shrink-0 items-center">
          <Logo name={base.symbol} src={base.logo} size={32} />
          <Logo name={quote.symbol} src={quote.logo} size={32} className="-ml-3 ring-2 ring-surface" />
          {chainInfo ? (
            <Logo
              name={chainInfo.name}
              src={chainInfo.logo}
              shape="square"
              size={16}
              className="-right-1 -bottom-1 absolute ring-2 ring-surface"
            />
          ) : null}
        </span>
        <div className={labels}>
          <div className={firstLine}>
            {pair}
            {launchpad ? <Logo name={launchpad.name} src={launchpadLogo(launchpad.id)} size={16} /> : null}
            {hook ? (
              <span className="inline-flex size-4 shrink-0 items-center justify-center rounded-full bg-caution/10 inset-ring inset-ring-caution/70">
                <FishingHook aria-hidden className="size-2.5 text-caution" />
                <span className="sr-only">Custom hook</span>
              </span>
            ) : null}
            {badges}
          </div>
          <div className={secondLine}>
            {wrap ? <span className="sr-only">on {chainInfo?.name ?? chain},</span> : null}
            <Logo name={protocolInfo?.name ?? protocol} src={protocolInfo?.logo ?? null} size={14} />
            <span className="shrink-0 whitespace-nowrap">{feeLine}</span>
            <Tag>{versionLabel(version)}</Tag>
            {tags}
          </div>
        </div>
      </div>
    );
  return (
    <div className={row}>
      {/* The row's link: it covers the cell, under its controls, and is not loaded ahead for every row; a table row
          forwards a press elsewhere on it here (`data-row-link`). */}
      {href ? (
        <Link
          href={href}
          prefetch={false}
          aria-label={`Open ${pairName}`}
          data-row-link
          className="absolute inset-0 z-10"
        />
      ) : null}
      <Tooltip content={`Copy ${keyName} ${shortAddress(poolKey.value)}`}>
        <button
          type="button"
          aria-label={`Copy the ${keyName} of ${base.symbol} ${quote.symbol}${chainInfo ? ` ${chainInfo.name}` : ''}`}
          onClick={() => void logos.run()}
          className="relative z-20 flex shrink-0 items-center rounded-pill transition-opacity duration-200 ease-ui hover:opacity-80 active:scale-95"
        >
          <span aria-hidden className="contents">
            <Logo name={base.symbol} src={base.logo} size={32} />
            <Logo
              name={quote.symbol}
              src={quote.logo}
              size={32}
              className="-ml-3 ring-2 ring-app transition-shadow duration-200 ease-ui group-hover:ring-surface"
            />
            {chainInfo ? (
              <Logo
                name={chainInfo.name}
                src={chainInfo.logo}
                shape="square"
                size={16}
                className="-right-1 -bottom-1 absolute ring-2 ring-app transition-shadow duration-200 ease-ui group-hover:ring-surface"
              />
            ) : null}
          </span>
          {/* Copied: a green check over the logos for a moment. */}
          {logos.copied ? (
            <span className="absolute inset-0 flex items-center justify-center rounded-pill bg-app/70">
              <Check aria-label="Copied" className="size-4 text-pos" />
            </span>
          ) : null}
        </button>
      </Tooltip>
      <div className={labels}>
        <div className={firstLine}>
          {pair}
          {/* A mark sits above the row's link area, so it can be pointed at and clicked. */}
          {launchpad ? (
            <SiteLogo
              name={launchpad.name}
              logo={launchpadLogo(launchpad.id)}
              size={16}
              href={launchpadUrl(launchpad.id, chainInfo?.id, base.address)}
            />
          ) : null}
          {hook ? <HookMark address={hook} chainId={chainInfo?.id} /> : null}
          {badges}
        </div>
        <div className={secondLine}>
          <SiteLogo
            name={protocolInfo?.name ?? protocol}
            logo={protocolInfo?.logo ?? null}
            size={14}
            href={protocolPoolUrl(protocol, chainInfo?.id, version, poolKey.value)}
          />
          <Tooltip
            content={spacing ? `Swap fee ${fee} · ${spacing.label.toLowerCase()} ${spacing.value}` : `Swap fee ${fee}`}
          >
            <span className="relative z-20 shrink-0 whitespace-nowrap">{feeLine}</span>
          </Tooltip>
          <Tooltip content={`${versionLabel(version)} pool`}>
            <Tag className="relative z-20">{versionLabel(version)}</Tag>
          </Tooltip>
          {tags}
        </div>
      </div>
    </div>
  );
}
