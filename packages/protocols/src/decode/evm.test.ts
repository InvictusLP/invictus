import fc from 'fast-check';
import { keccak256, toBytes, toEventSelector } from 'viem';
import { describe, expect, it } from 'vitest';
import { uniswapLogs } from '../../tests/uniswap-logs.ts';
import { v3 } from '../uniswap/v3.ts';
import { v4 } from '../uniswap/v4.ts';
import { createEvmDecoder } from './evm.ts';

const decoders = { v3: v3.decode.pool, v4: v4.decode.poolManager };
const swap = uniswapLogs[0];
if (!swap) throw new Error('No recorded logs');

const stringified = (args: Readonly<Record<string, unknown>>) =>
  Object.fromEntries(
    Object.entries(args).map(([name, value]) => [name, typeof value === 'bigint' ? String(value) : value]),
  );

describe('recorded logs', () => {
  it('cover both variants on both chains', () => {
    expect(new Set(uniswapLogs.map((recorded) => `${recorded.chain} ${recorded.variant}`))).toEqual(
      new Set(['eip155:8453 v3', 'eip155:8453 v4', 'eip155:4663 v3', 'eip155:4663 v4']),
    );
  });

  it.each(
    uniswapLogs.map((recorded) => [`${recorded.chain} ${recorded.variant} ${recorded.event}`, recorded] as const),
  )('decodes %s to its stored row exactly', (_name, recorded) => {
    const result = decoders[recorded.variant](recorded.log);
    expect(result).toMatchObject({ ok: true, eventName: recorded.event });
    if (result.ok) expect(stringified(result.args)).toStrictEqual(recorded.args);
  });
});

describe('strictness', () => {
  const decode = v3.decode.pool;

  it('refuses an unknown topic0, including another ABI’s event', () => {
    const unknown = { ...swap.log, topics: [`0x${'11'.repeat(32)}`, ...swap.log.topics.slice(1)] };
    expect(decode(unknown)).toMatchObject({ ok: false, error: { reason: 'unknown-event' } });
    expect(v3.decode.factory(swap.log)).toMatchObject({ ok: false, error: { reason: 'unknown-event' } });
    expect(v3.decode.pool(uniswapLogs.find((recorded) => recorded.variant === 'v4')?.log ?? swap.log)).toMatchObject({
      ok: false,
      error: { reason: 'unknown-event' },
    });
  });

  it('refuses a log without a valid shape', () => {
    for (const log of [
      { topics: [], data: '0x' },
      { topics: ['0x12'], data: '0x' },
      { topics: swap.log.topics, data: '0xzz' },
      { topics: swap.log.topics, data: '0x1' },
      { topics: [...swap.log.topics, ...swap.log.topics, ...swap.log.topics], data: swap.log.data },
      { topics: swap.log.topics, data: `0x${'00'.repeat(65_537)}` },
    ])
      expect(decode(log)).toMatchObject({ ok: false, error: { reason: 'invalid-log' } });
  });

  it('refuses data that is short, long, or has a topic missing', () => {
    expect(decode({ ...swap.log, data: swap.log.data.slice(0, -64) })).toMatchObject({
      ok: false,
      error: { reason: 'malformed-data' },
    });
    expect(decode({ ...swap.log, data: `${swap.log.data}${'00'.repeat(32)}` })).toMatchObject({
      ok: false,
      error: { reason: 'malformed-data' },
    });
    expect(decode({ ...swap.log, topics: swap.log.topics.slice(0, 2) })).toMatchObject({
      ok: false,
      error: { reason: 'malformed-data' },
    });
  });

  it('refuses a word with bits set above its type', () => {
    // The tick word of a v3 Swap is an int24; a dirty high byte is not a canonical encoding.
    const dirty = `${swap.log.data.slice(0, -64)}${'01'}${swap.log.data.slice(-62)}`;
    expect(decode({ ...swap.log, data: dirty })).toMatchObject({ ok: false, error: { reason: 'malformed-data' } });
  });

  it('refuses an indexed topic with bits set above its type', () => {
    const [topic0, sender, recipient] = swap.log.topics as [string, string, string];
    const dirty = `0x01${sender.slice(4)}`;
    expect(decode({ ...swap.log, topics: [topic0, dirty, recipient] })).toMatchObject({
      ok: false,
      error: { reason: 'malformed-data' },
    });
  });

  it('never returns a partial object or throws, for any bytes', () => {
    fc.assert(
      fc.property(fc.uint8Array({ maxLength: 200 }), fc.integer({ min: 0, max: 4 }), (bytes, topicCount) => {
        const data = `0x${Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')}`;
        const topics = [swap.log.topics[0] as string, ...swap.log.topics.slice(1)].slice(0, topicCount);
        const result = decode({ topics, data });
        return result.ok ? Object.keys(result.args).length === 5 : 'reason' in result.error;
      }),
      { numRuns: 500 },
    );
  });

  it('refuses an ABI it cannot decode strictly', () => {
    expect(() => createEvmDecoder([{ type: 'event', name: 'Anonymous', anonymous: true, inputs: [] }])).toThrow(
      TypeError,
    );
  });

  it('decodes an indexed string, which the log holds as a hash, and refuses another hash in its place', () => {
    const decode = createEvmDecoder([
      {
        type: 'event',
        name: 'Labelled',
        inputs: [
          { type: 'string', indexed: true, name: '' },
          { type: 'uint256', indexed: false, name: 'value' },
        ],
      },
    ]);
    const topic0 = toEventSelector('Labelled(string,uint256)');
    const label = keccak256(toBytes('hello'));
    const data = `0x${'0'.repeat(63)}9`;
    expect(decode({ topics: [topic0, label], data })).toMatchObject({ ok: true, eventName: 'Labelled' });
    expect(decode({ topics: [topic0], data })).toMatchObject({ ok: false });
    expect(decode({ topics: [topic0, label, label], data })).toMatchObject({ ok: false });
  });

  it('names a parameter the ABI leaves unnamed by its position, and decodes it as strictly as any other', () => {
    const decode = createEvmDecoder([
      { type: 'event', name: 'Unnamed', inputs: [{ type: 'uint256', indexed: false, name: '' }] },
    ]);
    const data = `0x${'0'.repeat(63)}7`;
    const topic0 = toEventSelector('Unnamed(uint256)');
    expect(decode({ topics: [topic0], data })).toEqual({ ok: true, eventName: 'Unnamed', args: { unnamed0: 7n } });
    expect(decode({ topics: [topic0], data: `${data}00` })).toMatchObject({ ok: false });
  });
});
