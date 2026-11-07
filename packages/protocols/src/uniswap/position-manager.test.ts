import { toEventSelector } from 'viem';
import { describe, expect, it } from 'vitest';
import { uniswapPositionLogs } from '../../tests/uniswap-position-logs.ts';
import { deployments } from './deployments.ts';
import { v3 } from './v3.ts';

const manager = deployments.find((d) => d.variant === 'v3' && d.role === 'positionManager');

describe('v3 position manager', () => {
  it('is the deployment the recorded logs came from', () => {
    expect(manager?.address.toLowerCase()).toBe(uniswapPositionLogs[0]?.log.address);
  });

  it('records every event a position history reads', () => {
    expect(new Set(uniswapPositionLogs.map((r) => r.event))).toEqual(
      new Set(['IncreaseLiquidity', 'DecreaseLiquidity', 'Collect', 'Transfer']),
    );
  });

  for (const recorded of uniswapPositionLogs) {
    it(`decodes the real ${recorded.event} at block ${recorded.log.blockNumber} to the arguments read by hand`, () => {
      const result = v3.decode.positionManager(recorded.log);
      if (!result.ok) throw new Error(result.error.message);
      expect(result.eventName).toBe(recorded.event);
      const decoded = Object.fromEntries(
        Object.entries(result.args).map(([key, value]) => [
          key,
          typeof value === 'bigint' ? value.toString() : String(value).toLowerCase(),
        ]),
      );
      expect(decoded).toEqual(recorded.args);
    });
  }

  it('refuses a log of another contract’s event and a truncated one', () => {
    const swap = toEventSelector('Swap(address,address,int256,int256,uint160,uint128,int24)');
    expect(v3.decode.positionManager({ topics: [swap], data: '0x' }).ok).toBe(false);
    const [first] = uniswapPositionLogs;
    if (!first) throw new Error('no recorded log');
    expect(v3.decode.positionManager({ topics: first.log.topics, data: first.log.data.slice(0, -64) }).ok).toBe(false);
  });
});
