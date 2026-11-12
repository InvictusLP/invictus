import { encodeAbiParameters, type Hex, stringToHex } from 'viem';
import { describe, expect, it } from 'vitest';
import { callsOf, factsOf } from './erc20.ts';

const ok = (data: Hex) => ({ ok: true as const, data });
const word = (n: number): Hex => `0x${n.toString(16).padStart(64, '0')}`;
const text = (value: string): Hex => encodeAbiParameters([{ type: 'string' }], [value]);
const failed = { ok: false as const };

describe('ERC-20 facts', () => {
  it('asks decimals, symbol and name of the token itself', () => {
    expect(callsOf('a'.repeat(40)).map((c) => [c.target, c.callData])).toEqual([
      [`0x${'a'.repeat(40)}`, '0x313ce567'],
      [`0x${'a'.repeat(40)}`, '0x95d89b41'],
      [`0x${'a'.repeat(40)}`, '0x06fdde03'],
    ]);
  });

  it('reads decimals with an ABI string symbol and name', () => {
    expect(factsOf([ok(word(6)), ok(text('USDC')), ok(text('USD Coin'))])).toEqual({
      decimals: 6,
      symbol: 'USDC',
      name: 'USD Coin',
    });
  });

  it('reads the legacy bytes32 form, up to the first zero byte', () => {
    const bytes32 = (value: string): Hex => stringToHex(value, { size: 32 });
    expect(factsOf([ok(word(18)), ok(bytes32('MKR')), ok(bytes32('Maker'))])).toMatchObject({
      symbol: 'MKR',
      name: 'Maker',
    });
  });

  it('keeps decimals when the symbol or name is missing, refused or hostile', () => {
    const facts = factsOf([ok(word(0)), failed, ok(text('a‮\nb'))]);
    expect(facts).toEqual({ decimals: 0, symbol: null, name: null });
    expect(factsOf([ok(word(8)), ok(text('x'.repeat(65))), ok('0x1234')])).toEqual({
      decimals: 8,
      symbol: null,
      name: null,
    });
  });

  it('gives nothing without valid decimals: a revert, a wide word, a value above 36, an empty answer', () => {
    expect(factsOf([failed, ok(text('A')), ok(text('A'))])).toBeUndefined();
    expect(factsOf([ok(word(37)), ok(text('A')), ok(text('A'))])).toBeUndefined();
    expect(factsOf([ok('0x'), ok(text('A')), ok(text('A'))])).toBeUndefined();
    expect(factsOf([ok(`0x${'f'.repeat(64)}`), ok(text('A')), ok(text('A'))])).toBeUndefined();
    expect(factsOf([undefined, undefined, undefined])).toBeUndefined();
  });

  it('accepts decimals 36, the largest the column holds', () => {
    expect(factsOf([ok(word(36)), failed, failed])?.decimals).toBe(36);
  });
});
