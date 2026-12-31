import type { WalletList } from '@invictus/schemas';
import { useWallets } from '@/features/portfolio/hooks/use-portfolio';
import { holdingText } from '@/features/portfolio/model/wallet-rules';
import { hasValue, shownNumber } from '@/lib/measured';
import { useAuth } from '@/providers/auth';

export type Balances = {
  /** `none` while signed out: no balance is read, and none is shown as zero. */
  status: 'none' | 'loading' | 'ready' | 'failed';
  /** The wallet a deposit is paid from: the one of the pool's family that holds the most on its chain. */
  wallet: string | null;
  /** That wallet as an operation names it (`family:address`), or null when there is none. */
  walletId: string | null;
  /**
   * The balance of a token on the pool's chain in that wallet and its price in US dollars, `amount` 0 when it holds
   * none; null when no balance is known.
   */
  of: (symbol: string) => { amount: number; priceUsd: number | null } | null;
  /** Reads the wallets again, when they could not be read; `retrying` while that read is on its way. */
  retry?: () => void;
  retrying?: boolean;
};

const holdingsOn = (wallet: WalletList['wallets'][number], chain: string) =>
  wallet.holdings.filter((holding) => holding.token.chain === chain);

/**
 * The balances a deposit into a pool on `chain` can be paid from (the `Bal` of the `rebuild` branch's deposit boxes),
 * read from the account's wallets only while there is a session (the demo account's are the mock API's). Display
 * figures for the panel; the quote and the preview decide what is sent.
 */
export function useBalances(chain: string): Balances {
  const auth = useAuth();
  const allowed = auth.status === 'signed-in';
  const wallets = useWallets(allowed);
  if (!allowed) return { status: 'none', wallet: null, walletId: null, of: () => null };
  if (wallets.isPending) return { status: 'loading', wallet: null, walletId: null, of: () => null };
  if (wallets.isError)
    return {
      status: 'failed',
      wallet: null,
      walletId: null,
      of: () => null,
      retry: () => void wallets.refetch(),
      retrying: wallets.isFetching,
    };
  const family = chain === 'solana' ? 'solana' : 'evm';
  const worth = (wallet: WalletList['wallets'][number]) =>
    holdingsOn(wallet, chain).reduce(
      (sum, holding) => sum + (hasValue(holding.valueUsd) ? Number(holding.valueUsd.value) : 0),
      0,
    );
  const chosen = wallets.data.wallets
    .filter((wallet) => wallet.family === family)
    .sort((a, b) => worth(b) - worth(a))[0];
  if (!chosen) return { status: 'ready', wallet: null, walletId: null, of: () => ({ amount: 0, priceUsd: null }) };
  return {
    status: 'ready',
    wallet: chosen.name,
    walletId: chosen.id,
    of: (symbol) => {
      const held = holdingsOn(chosen, chain).filter(
        (holding) => holding.token.symbol.toUpperCase() === symbol.toUpperCase(),
      );
      const price = held.find((holding) => hasValue(holding.priceUsd))?.priceUsd;
      return {
        // What may be spent: an operation in flight holds the rest, and a bridge still arriving is not here yet.
        amount: held.reduce((sum, holding) => sum + Number(holdingText(holding, 'available')), 0),
        priceUsd: shownNumber(price),
      };
    },
  };
}
