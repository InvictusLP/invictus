import { describe, expect, it } from 'vitest';
import { createFakeFetch, createManualClock, result } from '../../tests/index.ts';
import { ethereum } from '../registry/ethereum.ts';
import { createTransport } from '../transport/index.ts';
import { defaultTransportSettings } from '../transport/settings.ts';
import { readGasFees } from './fees.ts';

function setup(answer: Parameters<typeof createFakeFetch>[0]) {
  const { fetch, calls } = createFakeFetch(answer);
  const transport = createTransport({
    spec: ethereum,
    endpoints: [{ id: 'a', tier: 'primary', url: 'https://a.example.test/k' }],
    settings: defaultTransportSettings,
    clock: createManualClock(),
    fetch,
    log: { warn: () => {} },
  });
  return { transport, calls };
}

const hex = (n: bigint) => `0x${n.toString(16)}`;
const history = (rewards: bigint[][], baseFees: bigint[]) => ({
  oldestBlock: '0x1',
  baseFeePerGas: baseFees.map(hex),
  gasUsedRatio: rewards.map(() => 0.5),
  reward: rewards.map((row) => row.map(hex)),
});

describe('readGasFees', () => {
  it('takes the next block’s base fee and the median across blocks of each percentile', async () => {
    const rewards = [
      [1n, 5n, 9n],
      [100n, 100n, 100n], // an outlier block for every percentile
      [2n, 6n, 8n],
    ];
    const { transport, calls } = setup(() => result(history(rewards, [10n, 11n, 12n, 13n])));
    expect(await readGasFees(transport, 'live', 3)).toEqual({ baseFee: 13n, priorityFees: [2n, 6n, 9n] });
    expect(calls[0]?.method).toBe('eth_feeHistory');
    expect(calls[0]?.params).toEqual(['0x3', 'latest', [25, 50, 75]]);
  });

  it('accepts zero, equal rewards and numerically increasing hex quantities', async () => {
    const { transport } = setup(() =>
      result(
        history(
          [
            [0n, 0n, 0n],
            [15n, 16n, 16n],
          ],
          [1n, 2n, 3n],
        ),
      ),
    );
    expect(await readGasFees(transport, 'live', 2)).toEqual({ baseFee: 3n, priorityFees: [15n, 16n, 16n] });
  });

  it('keeps a fee beyond a safe integer exact', async () => {
    const big = 10n ** 20n;
    const { transport } = setup(() => result(history([[big, big, big]], [big, big + 1n])));
    expect(await readGasFees(transport, 'live', 1)).toEqual({ baseFee: big + 1n, priorityFees: [big, big, big] });
  });

  it('accepts the maximum 128-bit fee, including uppercase hex', async () => {
    const max = (1n << 128n) - 1n;
    const answer = history([[0n, max, max]], [0n, max]);
    answer.baseFeePerGas[1] = hex(max).toUpperCase();
    const { transport } = setup(() => result(answer));
    expect(await readGasFees(transport, 'live', 1)).toEqual({ baseFee: max, priorityFees: [0n, max, max] });
  });

  it.each([
    ['a decreasing first percentile pair', history([[2n, 1n, 3n]], [1n, 2n]), 1],
    ['a decreasing last percentile pair', history([[1n, 3n, 2n]], [1n, 2n]), 1],
    ['another number of blocks', history([[1n, 2n, 3n]], [1n, 2n]), 2],
    ['a reward row of the wrong width', { ...history([[1n, 2n, 3n]], [1n, 2n]), reward: [['0x1']] }, 1],
    ['a fee that is not a quantity', { ...history([[1n, 2n, 3n]], [1n, 2n]), baseFeePerGas: ['0x1', 'x'] }, 1],
    ['a fee with a leading zero', { ...history([[1n, 2n, 3n]], [1n, 2n]), baseFeePerGas: ['0x1', '0x01'] }, 1],
    ['a fee past 128 bits', history([[1n, 2n, 3n]], [1n, 1n << 128n]), 1],
    [
      'an oversized quantity',
      { ...history([[1n, 2n, 3n]], [1n, 2n]), reward: [['0x1', '0x2', `0x${'f'.repeat(10000)}`]] },
      1,
    ],
    ['no reward (a chain without it)', { baseFeePerGas: ['0x1', '0x2'] }, 1],
  ])('refuses %s and does not return a fee', async (_name, answer, blocks) => {
    const { transport } = setup(() => result(answer));
    await expect(readGasFees(transport, 'live', blocks)).rejects.toMatchObject({ kind: expect.any(String) });
  });

  it('refuses a block count outside 1 to 1024 before asking', async () => {
    const { transport, calls } = setup(() => result({}));
    for (const blocks of [0, 1025, 1.5])
      await expect(readGasFees(transport, 'live', blocks)).rejects.toThrow(RangeError);
    expect(calls).toHaveLength(0);
  });
});
