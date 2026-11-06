import type { ToSign } from '@invictus/contracts';
import type { Account, Signed } from './auth-types.ts';

// The sample session of the local mock API. Nothing here is in a build without the mock: `auth.tsx` loads this module
// only behind the build's own mock switch, which the bundler folds away.

/** The demo account signs nothing: the mock API takes a sample for each step, and sends nothing anywhere. */
export const signDemo = async (item: ToSign): Promise<Signed> => ({ bytes: `demo-signed-${item.index}` });

/** The demo account signs a challenge with a sample signature; the mock API takes it. */
export const signDemoChallenge = async (address: string) => `demo-signature-${address.slice(-6)}`;

/** The demo account's wallets have no key: there is nothing to export. */
export const exportDemoKey = async () => {
  throw new Error('The demo account has no key to export.');
};

/** The demo account's wallets are the mock API's: a made wallet is only an id the mock registers. */
let demoWallets = 0;
export const createDemoWallet = async () => {
  demoWallets += 1;
  return { privyWalletId: `demo-wallet-${demoWallets}` };
};

/** The account of the demo session: the mock API's wallets stand behind it (`mocks/data/portfolio.ts`, Main). */
export const DEMO_ACCOUNT: Account = {
  id: 'demo',
  name: 'Trader',
  handle: null,
  picture: null,
  address: '0x7a4e19c3b5d2f8a6e0c4b7d9f1a3e5c7b9d13f2c',
  method: 'wallet',
};
