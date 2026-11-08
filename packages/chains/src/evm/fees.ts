import { ChainError } from '../errors.ts';
import type { CallRequest, Transport } from '../transport/index.ts';

/** The reward percentiles asked of each block, lowest first: the three priority fees a caller can pay. */
export const FEE_PERCENTILES = [25, 50, 75] as const;

/** What one unit of gas costs now, in wei: the next block's base fee and the priority fee at each percentile. */
export type GasFees = Readonly<{ baseFee: bigint; priorityFees: readonly [bigint, bigint, bigint] }>;

const QUANTITY = /^0x(?:0|[1-9a-f][0-9a-f]*)$/i;
const MAX_WEI_HEX_DIGITS = 32; // 2^128 - 1: every quantity with at most 32 hex digits fits.

function wei(value: unknown, what: string): bigint {
  if (typeof value !== 'string' || !QUANTITY.test(value)) throw new ChainError('invalid', `${what}: not a quantity`);
  if (value.length > 2 + MAX_WEI_HEX_DIGITS) throw new ChainError('invalid', `${what}: out of range`);
  return BigInt(value);
}

function parseFeeHistory(answer: unknown, blocks: number): GasFees {
  const h = answer as { baseFeePerGas?: unknown; reward?: unknown } | null;
  const { baseFeePerGas, reward } = h ?? {};
  if (!Array.isArray(baseFeePerGas) || !Array.isArray(reward))
    throw new ChainError('invalid', 'feeHistory: missing fields');
  if (baseFeePerGas.length !== blocks + 1 || reward.length !== blocks)
    throw new ChainError('invalid', 'feeHistory: answers another number of blocks');
  const baseFee = wei(baseFeePerGas[blocks], 'feeHistory base fee');
  const rewards = reward.map((row: unknown) => {
    if (!Array.isArray(row) || row.length !== FEE_PERCENTILES.length)
      throw new ChainError('invalid', 'feeHistory: a reward row is malformed');
    const values = FEE_PERCENTILES.map((_, i) => wei(row[i], 'feeHistory reward'));
    for (let i = 1; i < values.length; i++) {
      if ((values[i] as bigint) < (values[i - 1] as bigint))
        throw new ChainError('invalid', 'feeHistory: reward percentiles are not nondecreasing');
    }
    return values;
  });
  const priorityFees = FEE_PERCENTILES.map((_, i) => {
    const column = rewards.map((row) => row[i] as bigint);
    column.sort((a: bigint, b: bigint) => (a < b ? -1 : a > b ? 1 : 0));
    return column[Math.floor(column.length / 2)] as bigint; // the median block, so one outlier block does not set the fee
  });
  return { baseFee, priorityFees: priorityFees as unknown as GasFees['priorityFees'] };
}

/**
 * One `eth_feeHistory` over the last `blocks` blocks: the next block's base fee and, for each percentile, the median
 * across those blocks of that percentile's priority fee. Poll no faster than the block time. O(blocks).
 */
export async function readGasFees(transport: Transport, channel: CallRequest['channel'], blocks = 5): Promise<GasFees> {
  if (!Number.isInteger(blocks) || blocks < 1 || blocks > 1024) throw new RangeError('blocks must be 1 to 1024');
  const answer = await transport.call({
    channel,
    methodClass: 'head',
    method: 'eth_feeHistory',
    params: [`0x${blocks.toString(16)}`, 'latest', [...FEE_PERCENTILES]],
    validate: (a) => void parseFeeHistory(a, blocks),
  });
  return parseFeeHistory(answer, blocks);
}
