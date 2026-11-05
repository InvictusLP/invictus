import { describe, expect, it } from 'vitest';
import { createFrameLimiter, parseFrame } from './messages.ts';

const topic = 'pool/base/uniswap/v3/base/0x4c36388be6f416a29c8d8eee81c771ce6be14b18';

describe('client frames', () => {
  it('parses each message of the contract', () => {
    const subscribe = { type: 'subscribe', topic, interval: '1m', screen: 'workstation', visible: true };
    expect(parseFrame(JSON.stringify(subscribe))).toEqual(subscribe);
    expect(parseFrame(JSON.stringify({ type: 'resync', topic }))).toEqual({ type: 'resync', topic });
    expect(parseFrame(JSON.stringify({ type: 'unsubscribe', topic }))).toEqual({ type: 'unsubscribe', topic });
  });

  it.each([
    ['not JSON', '{'],
    ['an unknown type', JSON.stringify({ type: 'hello' })],
    ['a topic outside pool/', JSON.stringify({ type: 'resync', topic: 'wallet/x' })],
    ['a missing field', JSON.stringify({ type: 'subscribe', topic })],
  ])('refuses %s', (_name, text) => {
    expect(parseFrame(text)).toBeNull();
  });
});

describe('frame limiter', () => {
  it('allows the maximum in a second and starts a new window after it', () => {
    const allow = createFrameLimiter(() => 3);
    expect([0, 1, 2, 3].map((t) => allow(1000 + t))).toEqual([true, true, true, false]);
    expect(allow(1999)).toBe(false);
    expect(allow(2000)).toBe(true);
  });
});
