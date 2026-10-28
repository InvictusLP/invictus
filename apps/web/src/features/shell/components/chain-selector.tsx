'use client';

import { Check, Globe } from 'lucide-react';
import { Logo } from '@/components/identity/logo';
import { CHAINS } from '@/components/identity/registry';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Tooltip } from '@/components/ui/tooltip';
import { useChainChoice } from '../hooks/use-chain-scope';

/** The chain filter of the top bar. The choice lives in the URL, so a link carries it, and is kept. No choice means all chains. */
export function ChainSelector() {
  const [chain, setChain] = useChainChoice();
  const selected = CHAINS.filter((item) => chain.includes(item.id));

  return (
    <DropdownMenu>
      <Tooltip content="Filter by chain">
        <DropdownMenuTrigger asChild>
          <Button
            variant="chip"
            size="icon"
            className="w-auto min-w-9"
            aria-label={`Chain: ${selected.length ? selected.map((item) => item.name).join(', ') : 'All chains'}`}
          >
            {selected.length > 0 ? (
              <span
                aria-hidden
                className={
                  selected.length === 1
                    ? 'flex items-center'
                    : 'mx-1 flex max-w-12 items-center overflow-x-auto lg:mx-2 lg:max-w-none lg:overflow-visible'
                }
              >
                {selected.map((item) => (
                  <Logo
                    key={item.id}
                    name={item.name}
                    src={item.logo}
                    shape="square"
                    size={16}
                    className="-ml-1 ring-2 ring-surface first:ml-0"
                  />
                ))}
              </span>
            ) : (
              <>
                <Globe aria-hidden className="lg:hidden" />
                <span aria-hidden className="mx-2 hidden items-center lg:flex">
                  {CHAINS.map((item) => (
                    <Logo
                      key={item.id}
                      name={item.name}
                      src={item.logo}
                      shape="square"
                      size={16}
                      className="-ml-1 ring-2 ring-surface first:ml-0"
                    />
                  ))}
                </span>
              </>
            )}
          </Button>
        </DropdownMenuTrigger>
      </Tooltip>
      <DropdownMenuContent align="end">
        <DropdownMenuLabel>Chain</DropdownMenuLabel>
        <DropdownMenuCheckboxItem
          checked={selected.length === 0}
          onSelect={(event) => event.preventDefault()}
          onCheckedChange={() => setChain(null)}
        >
          <span className="flex-1">All chains</span>
        </DropdownMenuCheckboxItem>
        {CHAINS.map((item) => (
          <DropdownMenuCheckboxItem
            key={item.id}
            checked={chain.includes(item.id)}
            onSelect={(event) => event.preventDefault()}
            onCheckedChange={() => {
              const next = CHAINS.filter((entry) =>
                entry.id === item.id ? !chain.includes(entry.id) : chain.includes(entry.id),
              ).map((entry) => entry.id);
              void setChain(next.length ? next : null);
            }}
          >
            <Logo name={item.name} src={item.logo} shape="square" size={16} />
            <span className="flex-1">{item.name}</span>
          </DropdownMenuCheckboxItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

const ROW =
  'flex min-h-12 w-full items-center gap-3 rounded-control px-3 text-left text-fg transition-colors duration-200 ease-ui hover:bg-fill-2 hover:text-white';

/**
 * The chain filter as a list of rows, for the phone's menu (owner, 2026-10-23): the same choice as `ChainSelector`,
 * in the URL, each row a check that turns its chain on or off, and "All chains" that clears them.
 */
export function ChainList() {
  const [chain, setChain] = useChainChoice();
  const mark = (on: boolean) => (
    <Check aria-hidden className={on ? 'size-4 shrink-0 text-white' : 'size-4 shrink-0 text-transparent'} />
  );
  return (
    <ul aria-label="Chains" className="flex flex-col gap-0.5 px-2 py-3">
      <li>
        <button type="button" aria-pressed={chain.length === 0} className={ROW} onClick={() => void setChain(null)}>
          <Globe aria-hidden className="size-5 shrink-0 text-fg-soft" />
          <span className="flex-1 font-medium">All chains</span>
          {mark(chain.length === 0)}
        </button>
      </li>
      {CHAINS.map((item) => {
        const on = chain.includes(item.id);
        return (
          <li key={item.id}>
            <button
              type="button"
              aria-pressed={on}
              className={ROW}
              onClick={() => {
                const next = CHAINS.filter((entry) => (entry.id === item.id ? !on : chain.includes(entry.id))).map(
                  (entry) => entry.id,
                );
                void setChain(next.length ? next : null);
              }}
            >
              <Logo name={item.name} src={item.logo} shape="square" size={20} />
              <span className="flex-1 font-medium">{item.name}</span>
              {mark(on)}
            </button>
          </li>
        );
      })}
    </ul>
  );
}

/** What the chain filter is set to, in words: "All chains", one name, or how many. */
export function useChainSummary() {
  const [chain] = useChainChoice();
  const selected = CHAINS.filter((item) => chain.includes(item.id));
  if (selected.length === 0) return 'All chains';
  if (selected.length === 1) return selected[0]?.name ?? 'All chains';
  return `${selected.length} chains`;
}
