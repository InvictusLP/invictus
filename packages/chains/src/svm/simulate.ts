import { z } from 'zod';
import { ChainError } from '../errors.ts';
import type { CallRequest, Transport } from '../transport/index.ts';
import type { SolanaAccount } from './accounts.ts';
import type { Commitment } from './slot.ts';

const MAX_ACCOUNTS = 100;
const MAX_WIRE_BYTES = 1232;
const BASE58_KEY = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

const base64Bytes = z
  .base64()
  .max(Math.ceil((10 * 1024 * 1024 * 4) / 3) + 4)
  .transform((text) => Buffer.from(text, 'base64'));

const answerSchema = z.object({
  context: z.object({ slot: z.number().int().nonnegative() }),
  value: z.object({
    // `null` is a run that succeeded; anything else is the node's reason it failed.
    err: z.unknown(),
    accounts: z
      .array(
        z
          .object({
            owner: z.string().min(32).max(44),
            lamports: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
            data: z.tuple([base64Bytes, z.literal('base64')]),
          })
          .nullable(),
      )
      .nullable(),
  }),
});

export type SimulatedAccounts = Readonly<{
  slot: number;
  /** True when the transaction failed in the simulation. */
  failed: boolean;
  /** The accounts after the transaction, in the order asked; `null` is an account that does not exist. */
  accounts: readonly (SolanaAccount | null)[];
}>;

/**
 * Runs the transaction's exact bytes through `simulateTransaction` (no signature check, a fresh blockhash, which the
 * node substitutes) and returns the named accounts as they would be afterwards. A run that failed carries no accounts
 * the caller may trust, and an answer for another number of keys is refused.
 */
export async function simulateAccounts(
  transport: Transport,
  channel: CallRequest['channel'],
  wire: Uint8Array,
  keys: readonly string[],
  options: { readonly commitment: Commitment; readonly minSlot?: number },
): Promise<SimulatedAccounts> {
  if (wire.length === 0 || wire.length > MAX_WIRE_BYTES) throw new ChainError('request', 'simulate: not a transaction');
  if (keys.length === 0 || keys.length > MAX_ACCOUNTS)
    throw new ChainError('request', `simulate: ask for 1 to ${MAX_ACCOUNTS} keys`);
  if (keys.some((key) => !BASE58_KEY.test(key))) throw new ChainError('request', 'simulate: malformed key');
  const parse = (answer: unknown): SimulatedAccounts => {
    const parsed = answerSchema.safeParse(answer);
    if (!parsed.success) throw new ChainError('invalid', 'simulate: malformed answer');
    const { context, value } = parsed.data;
    const failed = value.err !== null;
    if (!failed && value.accounts?.length !== keys.length)
      throw new ChainError('invalid', 'simulate: answers another number of keys');
    return {
      slot: context.slot,
      failed,
      accounts: failed
        ? []
        : (value.accounts ?? []).map((a) =>
            a === null ? null : { owner: a.owner, lamports: BigInt(a.lamports), data: new Uint8Array(a.data[0]) },
          ),
    };
  };
  return parse(
    await transport.call({
      channel,
      methodClass: 'simulate',
      method: 'simulateTransaction',
      params: [
        Buffer.from(wire).toString('base64'),
        {
          encoding: 'base64',
          commitment: options.commitment,
          sigVerify: false,
          replaceRecentBlockhash: true,
          accounts: { encoding: 'base64', addresses: keys },
          ...(options.minSlot !== undefined && { minContextSlot: options.minSlot }),
        },
      ],
      validate: (a) => void parse(a),
    }),
  );
}
