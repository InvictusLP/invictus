import { describe, expect, it } from 'vitest';
import { raydiumPrograms } from '../deployments.ts';
import { decodeClmmConfig } from './config.ts';

const program = raydiumPrograms[1].address;

function build(): Uint8Array {
  const data = new Uint8Array(117);
  const view = new DataView(data.buffer);
  data.set([0xda, 0xf4, 0x21, 0x68, 0xcb, 0xcb, 0x2b, 0x6f]);
  view.setUint32(43, 120_000, true);
  view.setUint32(47, 100, true);
  view.setUint16(51, 1, true);
  view.setUint32(53, 40_000, true);
  return data;
}

describe('decodeClmmConfig', () => {
  it('reads the fee rates and the tick spacing', () => {
    expect(decodeClmmConfig({ owner: program, data: build() }, program)).toEqual({
      ok: true,
      config: { protocolFeeRate: 120_000, tradeFeeRate: 100, tickSpacing: 1, fundFeeRate: 40_000 },
    });
  });

  it('refuses the wrong owner, the wrong account and the wrong length', () => {
    expect(decodeClmmConfig({ owner: 'x', data: build() }, program)).toMatchObject({
      error: { reason: 'wrong-owner' },
    });
    expect(decodeClmmConfig({ owner: program, data: new Uint8Array(117) }, program)).toMatchObject({
      error: { reason: 'unknown-account' },
    });
    expect(decodeClmmConfig({ owner: program, data: build().subarray(0, 100) }, program)).toMatchObject({
      error: { reason: 'malformed-data' },
    });
  });
});
