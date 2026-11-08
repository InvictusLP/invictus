import type { RawLog } from '@invictus/chains';
import { uniswapPositionLogs } from '@invictus/protocols/tests';
import { describe, expect, it } from 'vitest';
import { decodeManagerLogs } from './logs.ts';

const raw = (index: number): RawLog => {
  const recorded = uniswapPositionLogs[index];
  if (!recorded) throw new Error('no recorded log');
  return recorded.log as unknown as RawLog;
};

describe('decodeManagerLogs', () => {
  it('decodes real logs to the arguments read by hand and orders them by block and log index', () => {
    const logs = decodeManagerLogs([raw(1), raw(0), raw(1)]);
    expect(logs.map((log) => log.event)).toEqual(['Collect', 'IncreaseLiquidity']);
    expect(logs[0]).toMatchObject({ tokenId: 223724n, amount0: 1090480634747068n, amount1: 0n, block: 108074411n });
    expect(logs[1]).toMatchObject({ tokenId: 1556168n, amount0: 1114191882828769389n, logIndex: 44 });
  });

  it('refuses a removed log and one the manager does not decode', () => {
    expect(() => decodeManagerLogs([{ ...raw(0), removed: true }])).toThrow('removed');
    expect(() => decodeManagerLogs([{ ...raw(0), data: raw(0).data.slice(0, -64) }])).toThrow('does not decode');
  });
});
