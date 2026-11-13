import { handler } from '../../http/bind.ts';
import { addressText } from '../../reads/address.ts';
import { wireChain } from '../../reads/chain.ts';
import { offsetOf } from '../../reads/offset.ts';
import { type Vm, walletRefOf } from '../../reads/wallet.ts';

const PAGE = 50;

type Row = {
  id: string;
  at: string;
  usd: string;
  caip2: string;
  vm: Vm;
  address: Buffer;
  status: 'queued' | 'pending' | 'paid' | 'unknown';
  tx_hash: Buffer | null;
};

/**
 * The account's claims, newest first, as stored: the payout wallet by its wire reference, the chain by its slug, the
 * state the payer last recorded and the transaction hash once there is one. Reading changes nothing.
 */
export const listClaims = handler('listClaims', async (_ctx, { query }, call) => {
  const offset = offsetOf(query.cursor);
  const rows = await call.db(
    call.principal(),
    async (client) =>
      (
        await client.query<Row>(
          `SELECT c.public_id AS id, extract(epoch FROM c.requested_at)::bigint::text AS at, c.value_usd::text AS usd,
                  ch.caip2, w.vm, w.address, c.status, c.tx_hash
           FROM reward.claims c
           JOIN network.chains ch ON ch.chain_no = c.chain_no
           JOIN wallet.wallets w ON w.id = c.recipient_wallet_id AND w.principal_id = c.principal_id
           WHERE c.principal_id = nullif(current_setting('app.principal_id', true), '')::uuid
           ORDER BY c.requested_at DESC, c.id DESC LIMIT $1 OFFSET $2`,
          [PAGE + 1, offset],
        )
      ).rows,
  );
  return {
    rows: rows.slice(0, PAGE).map((row) => ({
      id: row.id,
      at: Number(row.at),
      amountUsd: row.usd,
      chain: wireChain(row.caip2),
      wallet: walletRefOf(row.vm, row.address),
      state: row.status,
      txHash: row.tx_hash ? addressText(row.caip2, row.tx_hash) : null,
    })),
    nextCursor: rows.length > PAGE ? String(offset + PAGE) : null,
  };
});
