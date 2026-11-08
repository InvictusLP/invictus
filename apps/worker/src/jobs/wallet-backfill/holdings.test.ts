import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { type Holding, type ManagerLog, walletHoldings } from './holdings.ts';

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

// Deliberately quadratic: find each receipt's next outgoing transfer, then scan its interval.
function naiveHoldings(logs: readonly ManagerLog[], wallet: string): Holding[] {
  const isWallet = (address: string) => address.toLowerCase() === wallet.toLowerCase();
  return logs.flatMap((receipt, start): Holding[] => {
    if (receipt.event !== 'Transfer' || !isWallet(receipt.to) || isWallet(receipt.from)) return [];
    const end = logs.findIndex(
      (log, index) =>
        index > start && log.tokenId === receipt.tokenId && log.event === 'Transfer' && isWallet(log.from),
    );
    const outgoing = logs[end];
    return [
      {
        tokenId: receipt.tokenId,
        openedHere: receipt.from.toLowerCase() === ZERO,
        from: { block: receipt.block, logIndex: receipt.logIndex },
        to: outgoing ? { block: outgoing.block, logIndex: outgoing.logIndex } : undefined,
        events: logs.flatMap((log, index) => {
          if (
            index <= start ||
            (end !== -1 && index >= end) ||
            log.tokenId !== receipt.tokenId ||
            log.event === 'Transfer'
          ) {
            return [];
          }
          return [
            {
              kind:
                log.event === 'IncreaseLiquidity'
                  ? 'increase'
                  : log.event === 'DecreaseLiquidity'
                    ? 'decrease'
                    : 'collect',
              amount0: log.amount0,
              amount1: log.amount1,
              block: log.block,
              logIndex: log.logIndex,
              txHash: log.txHash,
            },
          ];
        }),
      },
    ];
  });
}

const amount = fc.bigInt({ min: 0n, max: 2n ** 128n });
const activity = fc.record({
  event: fc.constantFrom('IncreaseLiquidity', 'DecreaseLiquidity', 'Collect'),
  amount0: amount,
  amount1: amount,
  upperCase: fc.boolean(),
  gap: fc.integer({ min: 1, max: 5 }),
});
const history = fc.record({
  mintedHere: fc.boolean(),
  // Each phase transfers to the other owner; four phases include reacquisition for either initial owner.
  phases: fc.array(fc.array(activity, { maxLength: 5 }), { minLength: 4, maxLength: 8 }),
});
const managerLogs = fc.array(history, { maxLength: 5 }).map((histories): ManagerLog[] => {
  const scheduled: { time: number; log: ManagerLog }[] = [];
  histories.forEach(({ mintedHere, phases }, token) => {
    const tokenId = BigInt(token + 1);
    let owner = ZERO;
    let time = 0;
    const append = (log: ManagerLog, gap: number) => {
      time += gap;
      scheduled.push({ time, log });
    };
    const stamp = { block: 0n, logIndex: 0, txHash: '' };
    phases.forEach((events, phase) => {
      const next = phase === 0 ? (mintedHere ? ME : OTHER) : owner === ME ? OTHER : ME;
      append({ ...stamp, event: 'Transfer', tokenId, from: owner, to: next.toUpperCase() }, 1);
      owner = next;
      for (const { event, amount0, amount1, upperCase, gap } of events) {
        append(
          {
            ...stamp,
            event,
            tokenId,
            amount0,
            amount1,
            recipient: upperCase ? OTHER.toUpperCase() : ME,
          },
          gap,
        );
      }
    });
  });
  // Preserve each token's valid ownership history while interleaving tokens. Include multiple logs per block.
  return scheduled
    .sort((a, b) => a.time - b.time)
    .map(({ log }, index) => ({
      ...log,
      block: BigInt(1 + Math.floor(index / 4)),
      logIndex: index % 4,
      txHash: `0x${index.toString(16).padStart(64, '0')}`,
    }));
});

describe('walletHoldings', () => {
  it('matches naive ownership intervals for ascending interleaved token histories', () => {
    fc.assert(
      fc.property(managerLogs, fc.boolean(), (logs, upperCase) => {
        const wallet = upperCase ? ME.toUpperCase() : ME;
        expect(walletHoldings(logs, wallet)).toEqual(naiveHoldings(logs, wallet));
      }),
      { numRuns: 300 },
    );
  });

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
