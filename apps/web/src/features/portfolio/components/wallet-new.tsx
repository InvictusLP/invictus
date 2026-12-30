'use client';

import { Plus } from 'lucide-react';
import { useState } from 'react';
import { Logo } from '@/components/identity/logo';
import { CHAINS } from '@/components/identity/registry';
import { Button } from '@/components/ui/button';
import { Popover, PopoverContent, PopoverHeader, PopoverTrigger } from '@/components/ui/popover';
import { Tooltip } from '@/components/ui/tooltip';
import { MOST_WALLETS } from '../model/wallet-rules';

const FAMILIES = [
  { family: 'evm', name: 'EVM', chains: CHAINS.filter((chain) => chain.id !== 'solana') },
  { family: 'solana', name: 'Solana', chains: CHAINS.filter((chain) => chain.id === 'solana') },
] as const;

type WalletNewProps = {
  /** Why each family can take no more wallets, or null when it can (wallet-rules, five of each). */
  full: Record<'evm' | 'solana', string | null>;
  onCreate: (family: 'evm' | 'solana') => void;
  /** Its icon alone, on a phone. */
  compact?: boolean;
};

/**
 * "New": a wallet for EVM chains or for Solana, chosen from a small panel, each with the logos of the chains it
 * reaches. One EVM wallet serves every EVM chain of the terminal; Solana needs a wallet of its own.
 */
export function WalletNew({ full, onCreate, compact = false }: WalletNewProps) {
  const [open, setOpen] = useState(false);
  const room = full.evm === null || full.solana === null;
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <Tooltip content={room ? 'New wallet' : `Limit: ${MOST_WALLETS} per family`}>
        <span className="flex">
          <PopoverTrigger asChild>
            <Button variant="chip" size={compact ? 'icon' : 'lg'} aria-label="New wallet" disabled={!room}>
              <Plus aria-hidden />
              {compact ? null : 'New'}
            </Button>
          </PopoverTrigger>
        </span>
      </Tooltip>
      <PopoverContent align="end" className="w-72">
        <PopoverHeader>New wallet</PopoverHeader>
        <ul className="flex flex-col p-1.5">
          {FAMILIES.map((option) => (
            <li key={option.family}>
              <button
                type="button"
                disabled={full[option.family] !== null}
                className="flex w-full items-center gap-3 rounded-control px-2.5 py-2.5 text-left transition-colors duration-200 ease-ui hover:bg-fill-2 disabled:pointer-events-none disabled:opacity-45"
                onClick={() => {
                  setOpen(false);
                  onCreate(option.family);
                }}
              >
                <span className="flex flex-col gap-1">
                  <span className="font-medium text-white">{option.name}</span>
                  {/* A full family says so in place of being chosen. */}
                  {full[option.family] ? <span className="text-fg-dim text-meta">{full[option.family]}</span> : null}
                  <span className="flex items-center gap-1">
                    {option.chains.map((chain) => (
                      <Logo key={chain.id} name={chain.name} src={chain.logo} shape="square" size={14} />
                    ))}
                  </span>
                </span>
              </button>
            </li>
          ))}
        </ul>
      </PopoverContent>
    </Popover>
  );
}
