import type { ClaimPage, ReferredPage } from '@invictus/contracts';
import { handler } from '../../http/bind.ts';
import { addressText } from '../../reads/address.ts';
import { wireChain } from '../../reads/chain.ts';
import { offsetOf } from '../../reads/offset.ts';

/** Rows per page of either list, the contract's bound. */
const PAGE = 50;

type ClaimRow = {
  id: string;
  at: string;
  amount: string;
  caip2: string;
  vm: 'evm' | 'svm';
  address: Buffer;
  status: ClaimPage['rows'][number]['state'];
  tx_hash: Buffer | null;
};

const CLAIMS = `
SELECT c.public_id AS id, extract(epoch FROM c.requested_at)::bigint::text AS at, c.value_usd::text AS amount, ch.caip2,
  w.vm, w.address, c.status, c.tx_hash
FROM reward.claims c
JOIN network.chains ch ON ch.chain_no = c.chain_no
JOIN wallet.wallets w ON w.id = c.recipient_wallet_id AND w.principal_id = c.principal_id
ORDER BY c.requested_at DESC, c.id DESC LIMIT $1 OFFSET $2`;

/** The account's claims, newest first. Payment is shown as stored: `unknown` stays `unknown` until it can be proven. */
export const listClaims = handler('listClaims', async (_ctx, { query }, call): Promise<ClaimPage> => {
  const offset = offsetOf(query.cursor);
  const rows = await call.db(
    call.principal(),
    async (client) => (await client.query<ClaimRow>(CLAIMS, [PAGE + 1, offset])).rows,
  );
  return {
    rows: rows.slice(0, PAGE).map((row) => ({
      id: row.id,
      at: Number(row.at),
      amountUsd: row.amount,
      chain: wireChain(row.caip2),
      wallet: addressText(row.vm === 'svm' ? 'solana:' : 'eip155:', row.address),
      state: row.status,
      txHash: row.tx_hash === null ? null : addressText(row.caip2, row.tx_hash),
    })),
    nextCursor: rows.length > PAGE ? String(offset + PAGE) : null,
  };
});

type ReferredRow = { id: string; joined: string; kind: 'direct' | 'indirect'; points: string; earned: string };

// The referrer's side only (the table also shows a user the row of their own referrer). The id is a stable digest of
// the referral, so the page never shows who a user is; the referred user's name is theirs to show and is not readable
// under row-level security, so the handle is null.
const REFERRED = `
SELECT substr(encode(sha256(convert_to(r.referred_id::text, 'UTF8')), 'hex'), 1, 16) AS id,
  extract(epoch FROM r.attached_at)::bigint::text AS joined, r.kind, trunc(r.points)::text AS points,
  r.earned_usd::text AS earned
FROM reward.referrals r
WHERE r.referrer_id = nullif(current_setting('app.principal_id', true), '')::uuid
ORDER BY r.attached_at DESC, r.referred_id LIMIT $1 OFFSET $2`;

/** The users the account referred, newest first, masked. */
export const listReferred = handler('listReferred', async (_ctx, { query }, call): Promise<ReferredPage> => {
  const offset = offsetOf(query.cursor);
  const rows = await call.db(
    call.principal(),
    async (client) => (await client.query<ReferredRow>(REFERRED, [PAGE + 1, offset])).rows,
  );
  return {
    rows: rows.slice(0, PAGE).map((row) => ({
      id: row.id,
      handle: null,
      joinedAt: Number(row.joined),
      kind: row.kind,
      points: row.points,
      earnedUsd: row.earned,
    })),
    nextCursor: rows.length > PAGE ? String(offset + PAGE) : null,
  };
});
