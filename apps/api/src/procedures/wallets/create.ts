import { handler, type Output } from '../../http/bind.ts';
import { AppError } from '../../http/problem.ts';
import { accountWalletOf, type WalletRow, walletKeyOf } from '../../reads/wallet.ts';
import { importDigest, requireStepUp } from '../account/step-up.ts';

const PRINCIPAL =
  "SELECT privy_user_id FROM users.principals WHERE id = nullif(current_setting('app.principal_id', true), '')::uuid";
const OWN = `
SELECT vm, address, kind, label, privy_wallet_id FROM wallet.wallets
WHERE privy_wallet_id = $1 AND removed_at IS NULL`;
const PROVENANCE = `
SELECT origin FROM wallet.wallets WHERE privy_wallet_id = $1 FOR UPDATE`;
// A wallet that was removed comes back under its key; one that is live is left as it is, and answers as made.
const INSERT = `
INSERT INTO wallet.wallets (principal_id, vm, address, kind, origin, privy_wallet_id, label)
VALUES ($1, $2, $3, $4, $5, $6, $7)
ON CONFLICT (privy_wallet_id) DO UPDATE
  SET removed_at = NULL, label = EXCLUDED.label, kind = EXCLUDED.kind, origin = EXCLUDED.origin
  WHERE wallet.wallets.removed_at IS NOT NULL
RETURNING vm, address, kind, label, privy_wallet_id`;
// One outbox row per new wallet, in the transaction that adds it: the worker backfills the wallet's history from it.
const ANNOUNCE = "INSERT INTO system.outbox (topic, key, payload) VALUES ('wallet.added', $1, $2)";

const UNAVAILABLE = () =>
  new AppError(503, 'wallets_unavailable', 'Registering a wallet is not available', { retryAfterSeconds: 30 });

/**
 * Registers a wallet made or imported through Privy, after the vendor itself says it is the session's user's (the
 * check fails closed). An import also spends a step-up. A wallet already registered under this key answers as it was
 * made and writes nothing more, so a retry adds no second outbox row. Five signing wallets per family, and an address
 * another account holds, are 409.
 */
export const createWallet = handler(
  'createWallet',
  async ({ walletDirectory }, { body }, call): Promise<Output<'createWallet'>> => {
    if (!walletDirectory) throw UNAVAILABLE();
    const { held, privyUserId } = await call.db(call.principal(), async (client) => ({
      held: (await client.query<WalletRow>(OWN, [body.privyWalletId])).rows[0],
      privyUserId: (await client.query<{ privy_user_id: string | null }>(PRINCIPAL)).rows[0]?.privy_user_id,
    }));
    if (held) return accountWalletOf(held);
    const vendor = privyUserId
      ? (await walletDirectory.listUserWallets(privyUserId)).find(
          (wallet) => wallet.id === body.privyWalletId && wallet.family === body.family,
        )
      : undefined;
    const key = vendor && walletKeyOf(`${vendor.family}:${vendor.address}`);
    if (!vendor || !key) throw new AppError(403, 'wallet_not_owned', 'This wallet is not the account’s at Privy');
    const made = await call.db(call.principal(), async (client) => {
      const previous = (await client.query<{ origin: string | null }>(PROVENANCE, [body.privyWalletId])).rows[0];
      // Ownership alone proves no provenance. Unknown wallets take the import path, and an import stays imported.
      const origin = previous?.origin === 'imported' || vendor.origin !== 'created' ? 'imported' : 'created';
      // The proof must have been started for this very Privy wallet: one for another wallet spends nothing here.
      if (origin === 'imported')
        await requireStepUp(client, body.stepUpId, 'import-wallet', undefined, importDigest(body.privyWalletId));
      try {
        const inserted = (
          await client.query<WalletRow>(INSERT, [
            call.principal(),
            key.vm,
            key.address,
            origin === 'imported' ? 'imported' : 'embedded',
            origin,
            body.privyWalletId,
            body.name,
          ])
        ).rows[0];
        if (!inserted) return (await client.query<WalletRow>(OWN, [body.privyWalletId])).rows[0];
        await client.query(ANNOUNCE, [
          `${vendor.family}:${vendor.address}`,
          { type: 'wallet.added', v: 1, wallet: `${vendor.family}:${vendor.address}` },
        ]);
        return inserted;
      } catch (error) {
        const code = (error as { code?: string }).code;
        if (code === '23505' || code === '42501')
          throw new AppError(409, 'wallet_taken', 'This wallet is already registered');
        if (code === '23514') throw new AppError(409, 'wallet_limit', 'At most five wallets per family');
        throw error;
      }
    });
    if (!made) throw new AppError(409, 'wallet_taken', 'This wallet is already registered');
    return accountWalletOf(made);
  },
);
