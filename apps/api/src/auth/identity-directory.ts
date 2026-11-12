import { GuardedFetchError, guardedFetch } from '@invictus/providers';
import { z } from 'zod';

/** A login method the vendor says a user has linked, as a row of `users.identities` holds it. */
export type VendorLogin = { readonly provider: 'google' | 'wallet'; readonly subject: string };

/** What the linked logins of an account are read against: the vendor's own answer about its user. */
export type IdentityDirectory = {
  /** Throws when the vendor cannot be asked or answers something unreadable (the caller fails closed). */
  readonly listLogins: (privyUserId: string) => Promise<readonly VendorLogin[]>;
};

const BASE = 'https://api.privy.io/v1/users/';
const account = z.object({
  type: z.string().max(64),
  subject: z.string().min(1).max(256).optional(),
  address: z.string().min(1).max(128).optional(),
  wallet_client: z.string().max(64).optional(),
});
const user = z.object({ linked_accounts: z.array(z.unknown()).max(200) });

/**
 * The vendor's REST read of one user (basic auth with the app id and secret). Google logins carry the `sub` of the
 * Google account; a wallet login is an external wallet (an embedded wallet of the vendor is a wallet of the account,
 * not a login). Other methods are not stored here, and Telegram links are written by the bot's own flow.
 */
export const createPrivyIdentityDirectory = (
  { appId, appSecret }: { appId: string; appSecret: string },
  fetcher: typeof guardedFetch = guardedFetch,
): IdentityDirectory => ({
  listLogins: async (privyUserId) => {
    try {
      const result = await fetcher(`${BASE}${encodeURIComponent(privyUserId)}`, {
        contentTypes: ['application/json'],
        maxBytes: 262_144,
        timeoutMs: 5000,
        headers: {
          authorization: `Basic ${Buffer.from(`${appId}:${appSecret}`).toString('base64')}`,
          'privy-app-id': appId,
        },
      });
      if (result.status !== 200) throw new Error(`vendor answered ${result.status}`);
      const { linked_accounts } = user.parse(JSON.parse(Buffer.from(result.body).toString('utf8')));
      return linked_accounts.flatMap((raw): VendorLogin[] => {
        const parsed = account.safeParse(raw);
        if (!parsed.success) return [];
        const { type, subject, address, wallet_client } = parsed.data;
        if (type === 'google_oauth' && subject) return [{ provider: 'google', subject }];
        if (type === 'wallet' && address && wallet_client !== 'privy')
          return [{ provider: 'wallet', subject: address }];
        return [];
      });
    } catch (error) {
      // The message names neither the user nor the credentials.
      if (error instanceof GuardedFetchError || error instanceof z.ZodError || error instanceof SyntaxError)
        throw new Error('vendor user unavailable');
      throw error;
    }
  },
});
