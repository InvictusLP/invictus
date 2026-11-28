'use client';

import { Check, Copy } from 'lucide-react';
import { Logo } from '@/components/identity/logo';
import { CHAINS } from '@/components/identity/registry';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { DotField } from '@/components/ui/dot-field';
import { Tooltip } from '@/components/ui/tooltip';
import { useCopied } from '@/hooks';
import { copyText } from '@/lib/copy';
import type { Wallet } from '../model/wallet-rules';
import { Qr } from './qr';

/**
 * Receive: the address of a wallet as a QR code and as text, with the chains it can be sent on. The address is
 * written with its ends in white, since the ends are what a person checks.
 */
export function Receive({
  wallet,
  open,
  onOpenChange,
}: {
  wallet: Pick<Wallet, 'address' | 'name' | 'family'>;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { address } = wallet;
  const copied = useCopied(() => copyText(address));
  const chains = CHAINS.filter((chain) => (chain.id === 'solana') === (wallet.family === 'solana'));
  const lead = address.startsWith('0x') ? '0x' : '';
  const body = address.slice(lead.length);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        title={`Receive to ${wallet.name}`}
        description="The address of this wallet, as a QR code and as text"
        className="h-auto max-w-sm"
      >
        <div className="relative flex min-h-0 flex-col items-center gap-5 overflow-y-auto p-6">
          <DotField pattern="dot-grid" className="inset-0" />
          <div className="relative w-full max-w-64 rounded-card bg-fill-2 p-2.5 inset-ring inset-ring-line">
            <Qr value={address} label={`QR code of the address ${address}`} />
          </div>
          <div className="relative flex w-full flex-col items-center gap-2.5">
            <div className="flex items-center gap-1.5">
              {chains.map((chain) => (
                <Tooltip key={chain.id} content={chain.name}>
                  <span className="flex">
                    <Logo name={chain.name} src={chain.logo} shape="square" size={20} />
                  </span>
                </Tooltip>
              ))}
            </div>
            {/* One piece, so it reads as it is pasted. The first and last four characters, the ones a user checks,
                are white; an `0x` before them is not part of what is checked, so it stays quiet. */}
            <p className="num w-full break-all text-center text-fg-muted text-meta">
              {lead}
              <span className="whitespace-nowrap font-semibold text-white">{body.slice(0, 4)}</span>
              {body.slice(4, -4)}
              <span className="whitespace-nowrap font-semibold text-white">{body.slice(-4)}</span>
            </p>
          </div>
        </div>
        {/* As the footer of the settings: the one action at its own size at the right end, not a bar. */}
        <footer className="flex shrink-0 justify-end border-line border-t p-4">
          <Button size="lg" onClick={() => void copied.run()}>
            {copied.copied ? <Check aria-hidden className="text-pos" /> : <Copy aria-hidden />}
            {copied.copied ? 'Copied' : 'Copy address'}
          </Button>
        </footer>
      </DialogContent>
    </Dialog>
  );
}
