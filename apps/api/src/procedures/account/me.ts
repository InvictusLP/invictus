import type { PrivateClient } from '../../auth/db.ts';
import type { Output } from '../../http/bind.ts';
import { handler } from '../../http/bind.ts';
import { addressText } from '../../reads/address.ts';
import type { ApiSettings } from '../../settings.ts';

type Account = Output<'getMe'>;

const PRINCIPAL = `
SELECT public_id, username, extract(epoch FROM created_at)::bigint::text AS created
FROM users.principals WHERE id = nullif(current_setting('app.principal_id', true), '')::uuid`;
const IDENTITIES = `
SELECT provider, subject, extract(epoch FROM linked_at)::bigint::text AS linked
FROM users.identities WHERE unlinked_at IS NULL ORDER BY linked_at, id LIMIT 10`;
const WALLETS = `
SELECT vm, address, kind, label, privy_wallet_id
FROM wallet.wallets WHERE removed_at IS NULL AND kind <> 'watch' ORDER BY created_at, id LIMIT 10`;
const CONSENTS = `
SELECT DISTINCT ON (kind, text_version) kind, text_version, extract(epoch FROM given_at)::bigint::text AS given
FROM users.consents WHERE withdrawn_at IS NULL ORDER BY kind, text_version, given_at LIMIT 20`;
// Whether each required text is accepted is asked on its own, so it never depends on the bounded list above.
const REQUIRED_GIVEN = `
SELECT DISTINCT kind, text_version FROM users.consents
WHERE withdrawn_at IS NULL AND (kind, text_version) IN (SELECT * FROM unnest($1::text[], $2::text[]))`;

const short = (text: string) => (text.length > 12 ? `${text.slice(0, 6)}…${text.slice(-4)}` : text);

/**
 * The signed-in account, read inside the caller's own transaction (so row-level security shows only their rows).
 * A consent still to accept is a required text, at its current version, that the account has no row for. `mfa` is not
 * stored here, so it is null (unknown) until the linked logins are read from the vendor.
 */
export async function readAccount(
  client: PrivateClient,
  consents: ApiSettings['api.account']['consents'],
  nowSeconds: number,
): Promise<Account> {
  const principal = await client.query<{ public_id: string; username: string | null; created: string }>(PRINCIPAL);
  const identities = await client.query<{
    provider: 'google' | 'telegram' | 'wallet';
    subject: string;
    linked: string;
  }>(IDENTITIES);
  const wallets = await client.query<{
    vm: 'evm' | 'svm';
    address: Buffer;
    kind: string;
    label: string | null;
    privy_wallet_id: string | null;
  }>(WALLETS);
  const accepted = await client.query<{ kind: 'terms' | 'risk'; text_version: string; given: string }>(CONSENTS);
  const me = principal.rows[0];
  if (!me) throw new Error('the principal of a session has no row');
  const givenRows = await client.query<{ kind: string; text_version: string }>(REQUIRED_GIVEN, [
    consents.map(({ kind }) => kind),
    consents.map(({ version }) => version),
  ]);
  const given = new Set(givenRows.rows.map((row) => `${row.kind}:${row.text_version}`));
  return {
    id: me.public_id,
    username: me.username,
    picture: null,
    identities: identities.rows.map((row) => ({
      method: row.provider,
      label: row.provider === 'wallet' ? row.subject.slice(0, 80) : '',
      linkedAt: Number(row.linked),
    })),
    wallets: wallets.rows.map((row) => {
      const family = row.vm === 'evm' ? 'evm' : 'solana';
      const address = addressText(family === 'evm' ? 'eip155:1' : 'solana:mainnet', row.address);
      const linked = row.kind === 'linked';
      return {
        id: `${family}:${address}`,
        family,
        address,
        kind: linked ? ('linked' as const) : ('embedded' as const),
        name: row.label ?? short(address),
        privyWalletId: linked ? null : row.privy_wallet_id,
      };
    }),
    consents: accepted.rows
      .filter((row) => row.kind === 'terms' || row.kind === 'risk')
      .map((row) => ({ kind: row.kind, version: row.text_version, acceptedAt: Number(row.given) })),
    requiredConsents: consents.filter(({ kind, version }) => !given.has(`${kind}:${version}`)),
    mfa: null,
    createdAt: Number(me.created),
    asOf: nowSeconds,
  };
}

/** The signed-in account: its wallets, linked logins and the consents still required before the app opens. */
export const getMe = handler('getMe', ({ settings, clock }, _input, call) =>
  call.db(call.principal(), (client) =>
    readAccount(client, settings()['api.account'].consents, Math.floor(clock.now() / 1000)),
  ),
);
