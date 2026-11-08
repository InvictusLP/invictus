import { describe, expect, it } from 'vitest';
import { type ManagerLog, walletHoldings } from './holdings.ts';

const ME = '0x00000000000000000000000000000000000000aa';
const OTHER = '0x00000000000000000000000000000000000000bb';
const ZERO = '0x0000000000000000000000000000000000000000';

let n = 0;
const at = () => ({ block: BigInt(++n), logIndex: 0, txHash: `0x${n.toString(16).padStart(64, '0')}` });
const transfer = (from: string, to: string, tokenId = 1n): ManagerLog => ({
  ...at(),
  event: 'Transfer',
  from,
  to,
  tokenId,
});
const add = (tokenId = 1n): ManagerLog => ({ ...at(), event: 'IncreaseLiquidity', tokenId, amount0: 5n, amount1: 6n });
const take = (tokenId = 1n): ManagerLog => ({
  ...at(),
  event: 'Collect',
  tokenId,
  recipient: ME,
  amount0: 1n,
  amount1: 0n,
});

describe('walletHoldings', () => {
  it('opens a holding at the mint and keeps the events while the wallet holds the token', () => {
    const [h] = walletHoldings([transfer(ZERO, ME), add(), take()], ME.toUpperCase().replace('0X', '0x'));
    expect(h?.openedHere).toBe(true);
    expect(h?.events.map((e) => e.kind)).toEqual(['increase', 'collect']);
    expect(h?.to).toBeUndefined();
  });

  it('skips logs before the wallet received the token and after it sent it on', () => {
    const logs = [transfer(ZERO, OTHER), add(), transfer(OTHER, ME), take(), transfer(ME, OTHER), add()];
    const out = logs[4];
    const holdings = walletHoldings(logs, ME);
    expect(holdings).toHaveLength(1);
    expect(holdings[0]?.openedHere).toBe(false);
    expect(holdings[0]?.events.map((e) => e.kind)).toEqual(['collect']);
    expect(holdings[0]?.to?.block).toBe(out?.block);
  });

  it('opens a new holding when the token comes back', () => {
    const logs = [transfer(ZERO, ME), transfer(ME, OTHER), transfer(OTHER, ME), add()];
    const holdings = walletHoldings(logs, ME);
    expect(holdings.map((h) => h.events.length)).toEqual([0, 1]);
    expect(holdings[1]?.openedHere).toBe(false);
  });

  it('keeps tokens apart and ignores a transfer to itself', () => {
    const logs = [transfer(ZERO, ME, 1n), transfer(ZERO, ME, 2n), add(2n), transfer(ME, ME, 1n)];
    const holdings = walletHoldings(logs, ME);
    expect(holdings.map((h) => [h.tokenId, h.events.length])).toEqual([
      [1n, 0],
      [2n, 1],
    ]);
  });

  it('refuses logs out of order', () => {
    const a = add();
    const b = add();
    expect(() => walletHoldings([b, a], ME)).toThrow(RangeError);
  });
});
