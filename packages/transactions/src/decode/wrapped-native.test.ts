import { encodeFunctionData, parseAbi } from 'viem';
import { describe, expect, it } from 'vitest';
import type { Call, Hex } from './call.ts';
import { createRegistry } from './registry.ts';
import { decodeCalls } from './tree.ts';
import { wrappedNative } from './wrapped-native.ts';

const CHAIN = 'eip155:1';
const TOKEN = '0x00000000000000000000000000000000000000c3' as Hex;
const abi = parseAbi(['function deposit() payable', 'function withdraw(uint256 amount)']);
const registry = createRegistry([wrappedNative(CHAIN, TOKEN, 'wrapped native')]);
const call = (data: Hex, value = 0n): Call => ({ to: TOKEN, data, value });

describe('wrappedNative', () => {
  it('reads the standard selectors: deposit() is 0xd0e30db0 and withdraw(uint256) is 0x2e1a7d4d', () => {
    expect(encodeFunctionData({ abi, functionName: 'deposit' })).toBe('0xd0e30db0');
    expect(encodeFunctionData({ abi, functionName: 'withdraw', args: [1n] }).slice(0, 10)).toBe('0x2e1a7d4d');
  });

  it('decodes a wrap with the value it sends, and an unwrap with its amount', () => {
    const wrap = decodeCalls(registry, CHAIN, [call(encodeFunctionData({ abi, functionName: 'deposit' }), 5n)]);
    expect(wrap).toMatchObject({ ok: true, leaves: [{ name: 'deposit', args: { name: 'deposit' }, value: 5n }] });
    const unwrap = decodeCalls(registry, CHAIN, [
      call(encodeFunctionData({ abi, functionName: 'withdraw', args: [7n] })),
    ]);
    expect(unwrap).toMatchObject({ ok: true, leaves: [{ name: 'withdraw', args: { amount: 7n }, value: 0n }] });
  });

  it.each([
    ['a deposit with bytes after the selector', '0xd0e30db0ff'],
    ['a withdraw with a word short', `0x2e1a7d4d${'00'.repeat(31)}`],
    ['a withdraw with a word too many', `0x2e1a7d4d${'00'.repeat(64)}`],
  ])('refuses %s as undecodable', (_name, data) => {
    expect(decodeCalls(registry, CHAIN, [call(data as Hex)])).toEqual({
      ok: false,
      refusal: { reason: 'undecodable', path: [0] },
    });
  });

  it('refuses any other function of the token, such as transfer, and another contract', () => {
    const transfer = encodeFunctionData({
      abi: parseAbi(['function transfer(address to, uint256 amount)']),
      functionName: 'transfer',
      args: [TOKEN, 1n],
    });
    expect(decodeCalls(registry, CHAIN, [call(transfer)])).toMatchObject({
      ok: false,
      refusal: { reason: 'unknown-selector' },
    });
    expect(decodeCalls(registry, CHAIN, [{ to: `0x${'11'.repeat(20)}`, data: '0xd0e30db0', value: 1n }])).toMatchObject(
      {
        ok: false,
        refusal: { reason: 'unknown-target' },
      },
    );
  });
});
