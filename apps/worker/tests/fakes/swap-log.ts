import type { RawLog } from '@invictus/chains';
import { uniswap } from '@invictus/protocols';
import { encodeAbiParameters, encodeEventTopics, type Hex } from 'viem';

export const Q96 = 2n ** 96n;
export const address = (n: number) => `0x${n.toString(16).padStart(40, '0')}` as Hex;
export const word = (n: number) => `0x${n.toString(16).padStart(64, '0')}`;

export function swapLog(block: number, logIndex: number, amount0: bigint, amount1: bigint, sqrtPrice: bigint): RawLog {
  const topics = encodeEventTopics({
    abi: uniswap.v3.abi.pool,
    eventName: 'Swap',
    args: { sender: address(1), recipient: address(2) },
  } as never);
  const data = encodeAbiParameters(
    [{ type: 'int256' }, { type: 'int256' }, { type: 'uint160' }, { type: 'uint128' }, { type: 'int24' }],
    [amount0, amount1, sqrtPrice, 1000n, 0],
  );
  return {
    address: address(9),
    topics: topics as string[],
    data,
    blockNumber: `0x${block.toString(16)}`,
    blockHash: word(block),
    transactionHash: word(1),
    transactionIndex: '0x0',
    logIndex: `0x${logIndex.toString(16)}`,
  };
}
