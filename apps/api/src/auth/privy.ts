import { GuardedFetchError, guardedFetch } from '@invictus/providers';
import { createAccessTokenVerifier } from '@invictus/wallets';
import { z } from 'zod';

const ISSUER = 'privy.io';

// A key's other members (`alg`, `use`) are dropped, and so is any key that is not P-256: the verifier fixes ES256.
const ecKey = z.object({
  kty: z.literal('EC'),
  crv: z.literal('P-256'),
  x: z.string().min(1).max(64),
  y: z.string().min(1).max(64),
  kid: z.string().min(1).max(128),
});
const keySet = z.object({ keys: z.array(z.unknown()).max(20) });

/** The vendor's access-token check, its key set read through the guarded fetch. */
export const createPrivyVerifier = (
  { appId, jwksUrl }: { appId: string; jwksUrl: string },
  fetcher: typeof guardedFetch = guardedFetch,
) =>
  createAccessTokenVerifier({
    issuer: ISSUER,
    audience: appId,
    fetchKeys: async () => {
      try {
        const result = await fetcher(jwksUrl, {
          contentTypes: ['application/json'],
          maxBytes: 65_536,
          timeoutMs: 5000,
        });
        if (result.status !== 200) throw new Error(`key set answered ${result.status}`);
        const { keys } = keySet.parse(JSON.parse(Buffer.from(result.body).toString('utf8')));
        return { keys: keys.flatMap((key) => (ecKey.safeParse(key).success ? [ecKey.parse(key)] : [])) };
      } catch (error) {
        if (error instanceof GuardedFetchError || error instanceof z.ZodError || error instanceof SyntaxError)
          throw new Error('key set unavailable');
        throw error;
      }
    },
  });
