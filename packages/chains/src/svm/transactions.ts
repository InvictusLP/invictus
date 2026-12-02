import { base58 } from '@scure/base';
import { z } from 'zod';
import { ChainError } from '../errors.ts';
import type { CallRequest, Transport } from '../transport/index.ts';
import type { Commitment } from './slot.ts';

/** `getSignaturesForAddress` answers at most this many signatures. */
const MAX_SIGNATURES = 1000;
/** Transactions of version 1 exist on the cluster: a lower ceiling makes the node refuse them. */
const MAX_VERSION = 1;
/** Agave LogCollector defaults to a 10,000-byte transaction log budget. */
const MAX_LOG_LINE_BYTES = 10_000;
const BASE58_KEY = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const SIGNATURE = /^[1-9A-HJ-NP-Za-km-z]{64,90}$/;

const key = z.string().regex(BASE58_KEY);
const slot = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const blockTime = z.number().int().nonnegative().nullable();

const signaturesSchema = z.array(
  z.object({ signature: z.string().regex(SIGNATURE), slot, blockTime, err: z.unknown().nullable() }),
);

export type SignatureInfo = Readonly<{
  signature: string;
  slot: number;
  /** Unix seconds, `null` while the cluster has no time for the block. */
  blockTime: number | null;
  failed: boolean;
}>;

const fail = (what: string): never => {
  throw new ChainError('invalid', `${what}: malformed answer`);
};

/**
 * The signatures of the transactions that touched `address`, newest first, at most `limit` of them. `before` starts
 * after that signature and `until` stops at it (excluded): a caller that remembers the newest signature it handled
 * reads only what is new. A signature is never repeated and slots never rise down the list, or the answer is refused.
 */
export async function getSignatures(
  transport: Transport,
  channel: CallRequest['channel'],
  address: string,
  options: {
    readonly commitment: Commitment;
    readonly limit: number;
    readonly before?: string;
    readonly until?: string;
    /** Refuse a node whose context at this commitment has not reached this slot. */
    readonly minContextSlot?: number;
  },
): Promise<readonly SignatureInfo[]> {
  const { commitment, limit, before, until, minContextSlot } = options;
  if (minContextSlot !== undefined && !slot.safeParse(minContextSlot).success)
    throw new ChainError('request', 'signatures: malformed minimum context slot');
  if (!BASE58_KEY.test(address)) throw new ChainError('request', 'signatures: malformed address');
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > MAX_SIGNATURES)
    throw new ChainError('request', `signatures: limit is 1 to ${MAX_SIGNATURES}`);
  for (const cursor of [before, until])
    if (cursor !== undefined && !SIGNATURE.test(cursor))
      throw new ChainError('request', 'signatures: malformed cursor');
  const parse = (answer: unknown): readonly SignatureInfo[] => {
    const parsed = signaturesSchema.safeParse(answer);
    if (!parsed.success || parsed.data.length > limit) return fail('signatures');
    const seen = new Set<string>();
    let previous = Number.POSITIVE_INFINITY;
    return parsed.data.map((row) => {
      if (seen.has(row.signature) || row.slot > previous) return fail('signatures');
      seen.add(row.signature);
      previous = row.slot;
      return { signature: row.signature, slot: row.slot, blockTime: row.blockTime, failed: row.err !== null };
    });
  };
  return parse(
    await transport.call({
      channel,
      methodClass: 'logs',
      method: 'getSignaturesForAddress',
      params: [
        address,
        {
          commitment,
          limit,
          ...(before !== undefined && { before }),
          ...(until !== undefined && { until }),
          ...(minContextSlot !== undefined && { minContextSlot }),
        },
      ],
      validate: (answer) => void parse(answer),
    }),
  );
}

const instruction = z.object({ programIdIndex: z.number().int().nonnegative(), data: z.string().max(1 << 16) });
const transactionSchema = z.object({
  slot,
  blockTime,
  transaction: z.object({
    signatures: z.array(z.string().regex(SIGNATURE)).min(1),
    message: z.object({ accountKeys: z.array(key) }),
  }),
  meta: z.object({
    err: z.unknown().nullable(),
    loadedAddresses: z.object({ writable: z.array(key), readonly: z.array(key) }).optional(),
    innerInstructions: z
      .array(z.object({ instructions: z.array(instruction) }))
      .nullable()
      .optional(),
    logMessages: z
      .array(
        z
          .string()
          .max(MAX_LOG_LINE_BYTES)
          .refine((line) => new TextEncoder().encode(line).length <= MAX_LOG_LINE_BYTES),
      )
      .nullable()
      .optional(),
  }),
});

/** A transaction as far as swap events need it: where it landed, the programs it called and what they emitted. */
export type SolanaTransaction = Readonly<{
  slot: number;
  blockTime: number | null;
  failed: boolean;
  /** The program log lines, in order; null when recording is unavailable. */
  logs: readonly string[] | null;
  /** Inner instructions in order, with resolved programs and data; null when recording is unavailable. */
  inner: readonly Readonly<{ program: string; data: Uint8Array }>[] | null;
}>;

/** Whether the runtime marked the transaction's recorded logs incomplete. */
export function transactionLogsTruncated(logs: readonly string[] | null | undefined): boolean {
  return logs?.includes('Log truncated') === true;
}

/**
 * One finalized or confirmed transaction by signature, or `null` when the node has none (not yet, or pruned). Account
 * keys are the transaction's own followed by the ones its address tables loaded, so an instruction's program index
 * always resolves; an index past them refuses the answer. Successful transactions must include the requested event
 * data (both sources by default). The first signature identifies the transaction. An incorrect identifier, disagreeing
 * signature-page metadata, or missing or truncated required event data makes the transport try another endpoint.
 */
export async function getTransaction(
  transport: Transport,
  channel: CallRequest['channel'],
  signature: string,
  commitment: Commitment,
  requiredData: 'logs' | 'inner' | 'both' = 'both',
  expected?: Pick<SignatureInfo, 'slot' | 'failed'>,
): Promise<SolanaTransaction | null> {
  if (!SIGNATURE.test(signature)) throw new ChainError('request', 'transaction: malformed signature');
  if (expected !== undefined && !slot.safeParse(expected.slot).success)
    throw new ChainError('request', 'transaction: malformed expected slot');
  const parse = (answer: unknown): SolanaTransaction | null => {
    if (answer === null) return null;
    const parsed = transactionSchema.safeParse(answer);
    if (!parsed.success) return fail('transaction');
    const { slot: at, blockTime: time, transaction, meta } = parsed.data;
    if (transaction.signatures[0] !== signature) return fail('transaction signature');
    const failed = meta.err !== null;
    if (expected !== undefined && (expected.slot !== at || expected.failed !== failed))
      return fail('transaction slot or status');
    if (!failed) {
      if (requiredData !== 'inner' && (meta.logMessages == null || transactionLogsTruncated(meta.logMessages)))
        return fail('transaction logs');
      if (requiredData !== 'logs' && meta.innerInstructions == null) return fail('transaction inner instructions');
    }
    const keys = [
      ...transaction.message.accountKeys,
      ...(meta.loadedAddresses?.writable ?? []),
      ...(meta.loadedAddresses?.readonly ?? []),
    ];
    const inner = meta.innerInstructions?.flatMap(({ instructions }) =>
      instructions.map((i) => {
        const program = keys[i.programIdIndex];
        let data: Uint8Array;
        try {
          data = base58.decode(i.data);
        } catch {
          return fail('transaction');
        }
        return program === undefined ? fail('transaction') : { program, data };
      }),
    );
    return {
      slot: at,
      blockTime: time,
      failed,
      logs: meta.logMessages ?? null,
      inner: inner ?? null,
    };
  };
  let transaction: SolanaTransaction | null | undefined;
  await transport.call({
    channel,
    methodClass: 'logs',
    method: 'getTransaction',
    params: [signature, { commitment, encoding: 'json', maxSupportedTransactionVersion: MAX_VERSION }],
    validate(answer) {
      transaction = parse(answer);
    },
  });
  return transaction === undefined ? fail('transaction') : transaction;
}

const blockSchema = z.object({ blockhash: key, blockTime });

/**
 * The hash of a block and its time, without the block's transactions; `null` for a slot that has no block (skipped).
 */
export async function getBlockHash(
  transport: Transport,
  channel: CallRequest['channel'],
  at: number,
  commitment: Commitment,
): Promise<Readonly<{ hash: Uint8Array; blockTime: number | null }> | null> {
  if (!Number.isSafeInteger(at) || at < 0) throw new ChainError('request', 'block: not a slot number');
  const parse = (answer: unknown) => {
    if (answer === null) return null;
    const parsed = blockSchema.safeParse(answer);
    if (!parsed.success) return fail('block');
    const hash = base58.decode(parsed.data.blockhash);
    return hash.length === 32 ? { hash, blockTime: parsed.data.blockTime } : fail('block');
  };
  return parse(
    await transport.call({
      channel,
      methodClass: 'logs',
      method: 'getBlock',
      // Both codes can also describe missing history. Only an unambiguous skip is a null answer.
      isNullError: (code, message) =>
        (code === -32007 || code === -32009) && new RegExp(`^Slot ${at} was skipped[.!]?$`, 'i').test(message.trim()),
      params: [
        at,
        { commitment, transactionDetails: 'none', rewards: false, maxSupportedTransactionVersion: MAX_VERSION },
      ],
      validate: (answer) => void parse(answer),
    }),
  );
}
