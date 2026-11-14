'use client';

import { useState } from 'react';
import { StateScreen } from '@/components/states/state-screen';
import { Button } from '@/components/ui/button';
import { useWalletEdits } from '@/features/portfolio/hooks/use-wallet-edits';
import { useAuth } from '@/providers/auth';

/** The name of the first wallet; the user renames it from Wallets. */
const FIRST_WALLET = 'Main wallet';

/**
 * The step after the consents for an account with no wallet: make one, through the wallet provider and the API, then
 * `onMade` gets its id and the account is read again. A wallet of the other family is added later from Wallets.
 */
export function FirstRun({ onMade }: { onMade: (id: string) => Promise<void> }) {
  const auth = useAuth();
  const { create } = useWalletEdits();
  const [making, setMaking] = useState(false);
  const make = async () => {
    setMaking(true);
    try {
      const id = await create('evm', FIRST_WALLET);
      if (id) await onMade(id);
    } finally {
      setMaking(false);
    }
  };
  return (
    <StateScreen
      code="Wallet"
      title="Make your wallet"
      actions={
        <>
          <Button size="lg" disabled={making || auth.status !== 'signed-in'} onClick={() => void make()}>
            {making ? 'Creating' : 'Create wallet'}
          </Button>
          {auth.status === 'signed-in' ? (
            <Button variant="quiet" size="lg" onClick={() => void auth.signOut()}>
              Sign out
            </Button>
          ) : null}
        </>
      }
    >
      You have no wallet yet. Make one to start; you will see its address next, to fund it.
    </StateScreen>
  );
}
