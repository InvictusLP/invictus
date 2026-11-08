import { recordAudit } from '../../audit.ts';
import { handler, type Output } from '../../http/bind.ts';
import { AppError } from '../../http/problem.ts';
import { wireChain } from '../../reads/chain.ts';
import { accountWalletOf, type WalletRow, walletKeyOf, walletRefOf } from '../../reads/wallet.ts';

const notFound = () => new AppError(404, 'not_found', 'Not found');

const RENAME = `
UPDATE wallet.wallets SET label = $3
WHERE vm = $1 AND address = $2 AND removed_at IS NULL AND kind <> 'watch'
RETURNING vm, address, kind, label, privy_wallet_id`;

/** Renames a wallet of the account; a wallet that is not theirs answers 404, like one that does not exist. */
export const renameWallet = handler(
  'renameWallet',
  async (_ctx, { path, body }, call): Promise<Output<'renameWallet'>> => {
    const key = walletKeyOf(path.id);
    if (!key) throw notFound();
    const { rows } = await call.db(call.principal(), (client) =>
      client.query<WalletRow>(RENAME, [key.vm, key.address, body.name]),
    );
    const row = rows[0];
    if (!row) throw notFound();
    return accountWalletOf(row);
  },
);

const LOCK = `
SELECT id FROM wallet.wallets
WHERE vm = $1 AND address = $2 AND removed_at IS NULL AND kind <> 'watch' FOR UPDATE`;
// An open operation holds the wallet on a chain while it holds the nonce lock there.
const BUSY = `
SELECT o.public_id, ch.caip2
FROM execution.nonces n
JOIN execution.operations o ON o.id = n.locked_by_operation_id AND o.principal_id = n.principal_id
JOIN network.chains ch ON ch.chain_no = n.chain_no
WHERE n.wallet_id = $1 AND n.locked_until > now()
ORDER BY n.locked_until DESC LIMIT 1`;
const REMOVE = 'UPDATE wallet.wallets SET removed_at = now() WHERE id = $1';

/** Stops showing a wallet; its history stays. A wallet an operation in flight holds is 409 `wallet_busy`. */
export const removeWallet = handler('removeWallet', async (_ctx, { path }, call): Promise<undefined> => {
  const key = walletKeyOf(path.id);
  if (!key) throw notFound();
  await call.db(call.principal(), async (client) => {
    const wallet = (await client.query<{ id: string }>(LOCK, [key.vm, key.address])).rows[0];
    if (!wallet) throw notFound();
    const busy = (await client.query<{ public_id: string; caip2: string }>(BUSY, [wallet.id])).rows[0];
    if (busy)
      throw new AppError(409, 'wallet_busy', 'An operation in flight holds this wallet', {
        operationId: busy.public_id,
        wallet: walletRefOf(key.vm, key.address),
        chain: wireChain(busy.caip2),
      });
    await client.query(REMOVE, [wallet.id]);
    await recordAudit(client, {
      action: 'wallet_remove',
      principal: call.principal(),
      subject: wallet.id,
      ip: call.ip,
    });
  });
});
