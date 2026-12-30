'use client';

import * as ToggleGroup from '@radix-ui/react-toggle-group';
import { Logo } from '@/components/identity/logo';
import type { ChainId } from '@/features/shell/hooks/use-chain-scope';
import { useWalletChain } from '../hooks/use-wallet-chain';

/**
 * The chain whose wallets are managed: a switch of the chains the top bar covers, each with its
 * logo, one on at a time. On a narrow screen the row scrolls.
 */
export function WalletChainSwitch() {
  const { chain, allowed, setChain } = useWalletChain();
  return (
    <ToggleGroup.Root
      type="single"
      aria-label="Chain to manage"
      value={chain.id}
      onValueChange={(next) => next && setChain(next as ChainId)}
      className="scroll-quiet edge-fade flex min-w-0 items-center gap-0.5 overflow-x-auto rounded-full bg-surface p-0.5 inset-ring inset-ring-line"
    >
      {allowed.map((item) => (
        <ToggleGroup.Item
          key={item.id}
          value={item.id}
          className="flex h-8 shrink-0 items-center gap-1.5 rounded-full px-3 font-medium text-fg-soft text-meta transition-colors duration-200 ease-ui hover:text-white data-[state=on]:bg-fill-5 data-[state=on]:text-white"
        >
          <span aria-hidden className="flex">
            <Logo name={item.name} src={item.logo} size={16} shape="square" />
          </span>
          {item.name}
        </ToggleGroup.Item>
      ))}
    </ToggleGroup.Root>
  );
}
