import { base58 } from '@scure/base';
import { z } from 'zod';
import { ChainError } from '../errors.ts';
import type { CallRequest, Transport } from '../transport/index.ts';
import type { Commitment } from './slot.ts';

/** `getMultipleAccounts` takes at most 100 keys. */
const MAX_ACCOUNTS = 100;
const MAX_DATA_BYTES = 10 * 1024 * 1024;
const BASE58_KEY = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

/** An account as the chain holds it; `lamports` is the native balance in base units. */
export type SolanaAccount = Readonly<{ owner: string; lamports: bigint; data: Uint8Array }>;

const base64Bytes = z
  .base64()
  .max(Math.ceil((MAX_DATA_BYTES * 4) / 3) + 4)
  .transform((text) => Buffer.from(text, 'base64'));

const answerSchema = z.object({
  context: z.object({ slot: z.number().int().nonnegative() }),
  value: z.array(
    z
      .object({
        owner: z
          .string()
          .min(32)
          .max(44)
          .pipe(
            z.string().refine((owner) => {
              try {
                return base58.decode(owner).length === 32;
              } catch {
                return false;
              }
            }),
          ),
        // A balance past 2^53 would already be rounded by JSON: it is refused, not stored inexact.
        lamports: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
        data: z.tuple([base64Bytes, z.literal('base64')]),
      })
      .nullable(),
  ),
});

/**
 * The accounts at `keys` in one `getMultipleAccounts`, all read at one slot: `null` is an account that does not
 * exist, never an empty one. An answer for another number of keys, or from before `minSlot`, is refused and the next
 * endpoint asked, so a lagging node cannot hand back state older than what the caller already holds.
 */
export async function getAccounts(
  transport: Transport,
  channel: CallRequest['channel'],
  keys: readonly string[],
  options: { readonly commitment: Commitment; readonly minSlot?: number },
): Promise<{ readonly slot: number; readonly accounts: readonly (SolanaAccount | null)[] }> {
  if (keys.length === 0 || keys.length > MAX_ACCOUNTS)
    throw new ChainError('request', `accounts: ask for 1 to ${MAX_ACCOUNTS} keys`);
  if (keys.some((key) => !BASE58_KEY.test(key))) throw new ChainError('request', 'accounts: malformed key');
  if (options.minSlot !== undefined && (!Number.isSafeInteger(options.minSlot) || options.minSlot < 0))
    throw new ChainError('request', 'accounts: minSlot must be a non-negative safe integer');
  const parse = (answer: unknown) => {
    const parsed = answerSchema.safeParse(answer);
    if (!parsed.success) throw new ChainError('invalid', 'accounts: malformed answer');
    const { context, value } = parsed.data;
    if (value.length !== keys.length) throw new ChainError('invalid', 'accounts: answers another number of keys');
    if (options.minSlot !== undefined && context.slot < options.minSlot)
      throw new ChainError('invalid', 'accounts: older than the slot asked for');
    return {
      slot: context.slot,
      accounts: value.map((a) =>
        a === null ? null : { owner: a.owner, lamports: BigInt(a.lamports), data: new Uint8Array(a.data[0]) },
      ),
    };
  };
  return parse(
    await transport.call({
      channel,
      methodClass: 'state',
      method: 'getMultipleAccounts',
      params: [
        keys,
        {
          commitment: options.commitment,
          encoding: 'base64',
          ...(options.minSlot !== undefined && { minContextSlot: options.minSlot }),
        },
      ],
      validate: (a) => void parse(a),
    }),
  );
}
