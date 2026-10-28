'use client';

import { Eye, EyeOff, LoaderCircle } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { PanelLabel } from '@/components/ui/panel';
import { Tooltip } from '@/components/ui/tooltip';
import { checkKey } from '../model/wallet-rules';

type WalletImportProps = {
  /** Why each family can take no more wallets, or null when it can (wallet-rules, five of each). */
  full: Record<'evm' | 'solana', string | null>;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Adds the wallet. Only its kind and its name leave this dialog; the key never does. */
  onImport: (wallet: { family: 'evm' | 'solana'; name: string | null }) => void;
};

/**
 * Imports a wallet from its private key, after the earlier terminal (`invictus`, branch `rebuild`, screenshot
 * `124-wallets-import`): the key, hidden as it is typed with a button to show it, an optional name, and the button
 * that imports it and selects it. The kind of wallet is read from the shape of the key. The key lives only in this
 * dialog's state and is cleared when the dialog closes; in the prototype it is checked and then dropped.
 */
export function WalletImport({ full, open, onOpenChange, onImport }: WalletImportProps) {
  const [key, setKey] = useState('');
  const [name, setName] = useState('');
  const [shown, setShown] = useState(false);
  const [busy, setBusy] = useState(false);
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const shape = checkKey(key);
  // A key of a family that is full is refused like a bad key, with the reason.
  const check = shape.family && full[shape.family] ? { family: null, problem: full[shape.family] ?? '' } : shape;
  const close = (next: boolean) => {
    if (!next) {
      // Nothing of the key outlives the dialog.
      setKey('');
      setName('');
      setShown(false);
      setBusy(false);
    }
    onOpenChange(next);
  };
  const submit = () => {
    if (!check.family || busy) return;
    const family = check.family;
    setBusy(true);
    timer.current = window.setTimeout(() => {
      onImport({ family, name: name.trim() || null });
      close(false);
    }, 900);
  };
  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogContent
        title="Import wallet"
        description="Paste the private key of an EVM or a Solana wallet"
        className="h-auto max-w-md"
      >
        <form
          className="flex flex-col gap-5 p-5"
          onSubmit={(event) => {
            event.preventDefault();
            submit();
          }}
        >
          <div className="flex flex-col gap-2">
            <div className="flex items-baseline justify-between gap-3">
              <PanelLabel>Private key</PanelLabel>
              {check.family ? (
                <span className="text-meta text-pos">{check.family === 'evm' ? 'EVM wallet' : 'Solana wallet'}</span>
              ) : null}
            </div>
            <div className="flex items-center gap-2">
              <Input
                aria-label="Private key"
                aria-invalid={key && check.problem ? true : undefined}
                type={shown ? 'text' : 'password'}
                autoComplete="off"
                spellCheck={false}
                placeholder="0x… or base58"
                value={key}
                disabled={busy}
                onChange={(event) => setKey(event.target.value)}
              />
              <Tooltip content={shown ? 'Hide key' : 'Show key'}>
                <Button
                  variant="quiet"
                  size="icon"
                  aria-label={shown ? 'Hide key' : 'Show key'}
                  onClick={() => setShown(!shown)}
                >
                  {shown ? <EyeOff aria-hidden /> : <Eye aria-hidden />}
                </Button>
              </Tooltip>
            </div>
            {key && check.problem ? <p className="text-meta text-neg">{check.problem}</p> : null}
          </div>
          <div className="flex flex-col gap-2">
            <PanelLabel>Name (optional)</PanelLabel>
            <Input
              aria-label="Name"
              maxLength={40}
              placeholder="Cold storage"
              value={name}
              disabled={busy}
              onChange={(event) => setName(event.target.value)}
            />
          </div>
          <div className="flex justify-end gap-2">
            <Button variant="quiet" size="lg" onClick={() => close(false)}>
              Cancel
            </Button>
            <Button type="submit" size="lg" disabled={!check.family || busy}>
              {busy ? <LoaderCircle aria-hidden className="animate-spin" /> : null}
              {busy ? 'Importing' : 'Import and select'}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
