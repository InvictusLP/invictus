import type { SanctionHit } from '@invictus/db';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';

export type SanctionsStore = {
  readonly lookup: (vm: 'evm' | 'svm', address: Buffer) => Promise<SanctionHit | null>;
  readonly summary: () => Promise<{ count: number; refreshedAt: Date | null }>;
};

const ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';

/** The 32 bytes of a base58 Solana account, or null for text that is not one. A few lines of plain code, no package. */
export function solanaBytes(text: string): Buffer | null {
  let value = 0n;
  for (const char of text) {
    const digit = ALPHABET.indexOf(char);
    if (digit < 0) return null;
    value = value * 58n + BigInt(digit);
  }
  if (value >= 1n << 256n) return null;
  return Buffer.from(value.toString(16).padStart(64, '0'), 'hex');
}

/** The base58 text of 32 account bytes: the inverse of `solanaBytes`, leading zero bytes as leading `1`s. */
export function solanaText(bytes: Buffer): string {
  let value = BigInt(`0x${bytes.toString('hex') || '0'}`);
  let text = '';
  while (value > 0n) {
    text = ALPHABET[Number(value % 58n)] + text;
    value /= 58n;
  }
  const zeros = bytes.findIndex((byte) => byte !== 0);
  return '1'.repeat(zeros < 0 ? bytes.length : zeros) + text;
}

const lookup = z
  .object({
    address: z
      .string()
      .trim()
      .min(32)
      .max(44)
      .or(z.string().regex(/^0x[0-9a-fA-F]{40}$/)),
  })
  .strict();

const problem = (reply: FastifyReply, status: 400, title: string) =>
  reply.code(status).type('application/problem+json').send({ type: 'about:blank', title, status });

/**
 * The sanctions list as the worker holds it: how many addresses and when it was refreshed, and whether one address is
 * on it. Read-only. An empty list says so (unavailable), not "nothing is listed": an empty list screens nothing.
 */
export function registerSanctions(app: FastifyInstance, deps: { readonly store: SanctionsStore }): void {
  const { store } = deps;

  app.get('/sanctions', async () => {
    const { count, refreshedAt } = await store.summary();
    return refreshedAt === null
      ? { state: 'unavailable', reason: 'the list has not been loaded yet' }
      : { state: 'exact', count, refreshedAt: refreshedAt.toISOString() };
  });

  app.get('/sanctions/lookup', async (request, reply) => {
    const parsed = lookup.safeParse(request.query);
    if (!parsed.success) return problem(reply, 400, 'Bad request');
    const text = parsed.data.address;
    const evm = text.startsWith('0x');
    const bytes = evm ? Buffer.from(text.slice(2), 'hex') : solanaBytes(text);
    if (!bytes) return problem(reply, 400, 'Bad request');
    const { refreshedAt } = await store.summary();
    // Not listed means nothing while the list is empty: say so rather than clear the address.
    if (refreshedAt === null) return { state: 'unavailable', reason: 'the list has not been loaded yet' };
    const hit = await store.lookup(evm ? 'evm' : 'svm', bytes);
    return hit
      ? {
          state: 'exact',
          listed: true,
          entry: hit.listEntry,
          listedOn: hit.listedOn?.toISOString().slice(0, 10) ?? null,
          listRefreshedAt: hit.refreshedAt.toISOString(),
        }
      : { state: 'exact', listed: false, listRefreshedAt: refreshedAt.toISOString() };
  });
}
