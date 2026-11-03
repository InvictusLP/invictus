'use client';

import { ArrowRight, Wallet } from 'lucide-react';
import type { Route } from 'next';
import { useRouter } from 'next/navigation';
import { Logo } from '@/components/identity/logo';
import { chainOf } from '@/components/identity/registry';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Skeleton } from '@/components/ui/skeleton';
import { Tooltip } from '@/components/ui/tooltip';
import { useWallets } from '@/features/portfolio/hooks/use-portfolio';
import { holdingText, sumDecimals, worthOf } from '@/features/portfolio/model/wallet-rules';
import { formatTokenAmount, formatUsdDollars } from '@/lib/format';
import { hasValue } from '@/lib/measured';
import { routes } from '@/lib/routes';
import { useAuth } from '@/providers/auth';

type WalletData = NonNullable<ReturnType<typeof useWallets>['data']>;
type Worth = WalletData['totalUsd'];

const known = (worth: Worth) => (hasValue(worth) ? worth : null);
const dollars = (worth: Worth) => {
  const value = known(worth);
  return value ? (formatUsdDollars(value.value) ?? 'Unavailable') : 'Unavailable';
};

type Holding = WalletData['wallets'][number]['holdings'][number];
type Gas = NonNullable<ReturnType<typeof chainOf>>['gas'];

/**
 * The coin that pays gas on a chain, held by every wallet together, or null when it cannot be told: a chain this app
 * does not know, or a native balance sent under another symbol than the chain's. A wallet's native balance is read
 * once, from the holding without an address or else from a contract that is that same balance, never from both.
 */
const gasOf = (data: WalletData, caip2: string, gas: Gas | undefined) => {
  if (!gas) return null;
  const same: readonly string[] = gas.same;
  const amounts: string[] = [];
  for (const wallet of data.wallets) {
    const here = wallet.holdings.filter((holding) => holding.token.chain === caip2);
    const native =
      here.find((holding) => holding.token.address === null) ??
      here.find((holding) => same.includes(holding.token.address?.toLowerCase() ?? ''));
    if (native && native.token.symbol !== gas.symbol) return null;
    if (native) amounts.push(holdingText(native, 'amount'));
  }
  return { ...gas, amount: sumDecimals(amounts.length ? amounts : ['0']) };
};

/** What every wallet holds on each chain together, the largest first; a chain with nothing on it is left out. */
const byChain = (data: WalletData) => {
  const groups = new Map<string, Holding[]>();
  for (const wallet of data.wallets)
    for (const holding of wallet.holdings)
      groups.set(holding.token.chain, [...(groups.get(holding.token.chain) ?? []), holding]);
  return [...groups]
    .map(([caip2, holdings]) => {
      const chain = chainOf(caip2);
      return { caip2, chain, worth: worthOf(holdings, data.asOf), gas: gasOf(data, caip2, chain?.gas) };
    })
    .sort((a, b) => Number(known(b.worth)?.value ?? -1) - Number(known(a.worth)?.value ?? -1));
};

const wallets = `${routes.portfolio}?tab=wallets` as Route;

/**
 * What the account holds in every wallet together, as a pill left of the account, from the same
 * read as Wallets. Only with a session; a figure that could not be read says so, and is never shown as zero. A stale
 * one is marked. Pressed, it opens a menu of the balance by chain, each opening Wallets on it.
 */
export function BalancePill() {
  const auth = useAuth();
  const router = useRouter();
  const signedIn = auth.status === 'signed-in';
  const read = useWallets(signedIn);
  if (!signedIn) return null;
  if (read.isPending)
    return (
      <span role="status" aria-label="Reading your balance" className="hidden lg:block">
        <Skeleton className="h-9 w-28" />
      </span>
    );
  const data = read.data;
  const total = data ? known(data.totalUsd) : null;
  const text = data ? dollars(data.totalUsd) : 'Unavailable';
  const chains = data ? byChain(data) : [];
  return (
    <DropdownMenu>
      <Tooltip content={total?.status === 'stale' ? 'Your balance, last known' : 'Your balance, every wallet together'}>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            aria-label={`Balance ${text}, by chain`}
            className="hidden h-9 shrink-0 items-center gap-2 rounded-full bg-surface pr-3.5 pl-1.5 font-medium text-white inset-ring inset-ring-line transition duration-200 ease-ui hover:bg-raised hover:inset-ring-line-hover data-[state=open]:bg-raised data-[state=open]:inset-ring-line-hover lg:inline-flex"
          >
            <span className="inline-flex size-6 items-center justify-center rounded-full bg-fill-3 text-fg-soft">
              <Wallet aria-hidden className="size-3.5" />
            </span>
            <span className={total ? 'num' : 'text-fg-dim text-meta'}>{text}</span>
            {total?.status === 'stale' ? <span className="text-caps text-fg-dim">stale</span> : null}
          </button>
        </DropdownMenuTrigger>
      </Tooltip>
      <DropdownMenuContent align="end" className="w-64">
        <div className="flex items-baseline justify-between gap-3 px-2.5 pt-2 pb-2.5">
          <span className="text-fg-dim text-meta">Balance</span>
          <span className={total ? 'num font-medium text-white' : 'text-fg-dim text-meta'}>{text}</span>
        </div>
        <DropdownMenuSeparator />
        {chains.length === 0 ? null : (
          <div className="flex justify-between px-2.5 pt-1.5 pb-1 text-caps text-fg-dim">
            <span>Gas</span>
            <span>On chain</span>
          </div>
        )}
        {chains.length === 0 ? (
          <p className="px-2.5 py-2 text-fg-dim text-meta">Nothing held on any chain yet.</p>
        ) : (
          chains.map(({ caip2, chain, worth, gas }) => {
            const name = chain?.name ?? 'Unknown chain';
            const empty = gas !== null && !/[1-9]/.test(gas.amount);
            const amount = gas ? `${formatTokenAmount(gas.amount) ?? gas.amount} ${gas.symbol}` : '';
            return (
              <DropdownMenuItem
                key={caip2}
                aria-label={`${name}: ${gas ? `${amount} for gas, ` : ''}${dollars(worth)} held`}
                onSelect={() => router.push(chain ? (`${wallets}&network=${chain.id}` as Route) : wallets)}
              >
                {/* The gas coin, marked with its chain unless the chain is drawn with that coin. */}
                <span className="relative flex shrink-0">
                  {gas ? (
                    <Logo name={gas.symbol} src={gas.logo} size={20} />
                  ) : (
                    <Logo name={name} src={chain?.logo ?? null} shape="square" size={20} />
                  )}
                  {gas && !gas.mark ? (
                    <Logo
                      name={name}
                      src={chain?.logo ?? null}
                      shape="square"
                      size={12}
                      className="-right-1 -bottom-1 absolute ring-2 ring-surface"
                    />
                  ) : null}
                </span>
                {gas ? (
                  <Tooltip content={empty ? `No ${gas.symbol} to pay gas on ${name}` : `${gas.symbol} on ${name}`}>
                    <span
                      className={empty ? 'num min-w-0 flex-1 truncate text-caution' : 'num min-w-0 flex-1 truncate'}
                    >
                      {amount}
                    </span>
                  </Tooltip>
                ) : (
                  <span className="min-w-0 flex-1 truncate text-fg-dim text-meta">{name}</span>
                )}
                <span className={known(worth) ? 'num text-white' : 'text-fg-dim text-meta'}>{dollars(worth)}</span>
              </DropdownMenuItem>
            );
          })
        )}
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={() => router.push(wallets)}>
          <span className="flex-1">Open Wallets</span>
          <ArrowRight aria-hidden />
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
