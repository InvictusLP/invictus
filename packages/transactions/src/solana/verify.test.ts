import { describe, expect, it } from 'vitest';
import type { SwapIntent } from './intent.ts';
import { type SolanaSimulation, type SolanaSimulationPort, verifySwapSimulation } from './verify.ts';

const swap: SwapIntent = {
  program: 'p',
  pool: 'pool',
  wallet: 'w',
  inputAccount: 'in',
  outputAccount: 'out',
  amountIn: 100n,
  minimumAmountOut: 90n,
  created: {},
  funded: 0n,
};
const state = (mint: string, amount: bigint, owner = 'w') => ({ mint, owner, amount });
const sim = (over: Partial<SolanaSimulation> = {}): SolanaSimulation => ({
  slot: 5n,
  failed: false,
  accounts: {
    in: { before: state('A', 1_000n), after: state('A', 900n) },
    out: { before: state('B', 0n), after: state('B', 95n) },
  },
  ...over,
});
const port = (answer: SolanaSimulation | Error): SolanaSimulationPort => ({
  simulate: async () => {
    if (answer instanceof Error) throw answer;
    return answer;
  },
});
const run = (answer: SolanaSimulation | Error, minimumOut = 92n) =>
  verifySwapSimulation(port(answer), { wire: new Uint8Array(), swap, minimumOut });

describe('verifySwapSimulation', () => {
  it('accepts the exact amount spent and at least the confirmed amount received', async () => {
    expect(await run(sim())).toEqual({ ok: true, spent: 100n, received: 95n, slot: 5n });
  });

  it('refuses a failed or unreadable simulation', async () => {
    expect(await run(sim({ failed: true }))).toEqual({ ok: false, reason: 'failed' });
    expect(await run(new Error('rpc'))).toEqual({ ok: false, reason: 'unreadable' });
    expect(await run(undefined as never)).toEqual({ ok: false, reason: 'unreadable' });
  });

  it("refuses accounts that are absent, not the wallet's, or of one mint", async () => {
    expect(await run(sim({ accounts: {} }))).toEqual({ ok: false, reason: 'accounts-unknown' });
    const foreign = sim({
      accounts: { ...sim().accounts, out: { before: state('B', 0n, 'x'), after: state('B', 95n, 'x') } },
    });
    expect(await run(foreign)).toEqual({ ok: false, reason: 'not-the-wallets' });
    const same = sim({ accounts: { ...sim().accounts, out: { before: state('A', 0n), after: state('A', 95n) } } });
    expect(await run(same)).toEqual({ ok: false, reason: 'same-mint' });
  });

  it('refuses more spent than the instruction states and less received than either minimum', async () => {
    const more = sim({ accounts: { ...sim().accounts, in: { before: state('A', 1_000n), after: state('A', 800n) } } });
    expect(await run(more)).toEqual({ ok: false, reason: 'wrong-amount-in' });
    expect(await run(sim(), 96n)).toEqual({ ok: false, reason: 'below-minimum-out' });
    expect(await run(sim(), 0n)).toEqual({ ok: false, reason: 'below-minimum-out' });
    const low = sim({ accounts: { ...sim().accounts, out: { before: state('B', 0n), after: state('B', 89n) } } });
    expect(await run(low, 50n)).toEqual({ ok: false, reason: 'below-minimum-out' });
  });

  it('starts an account the transaction creates at zero, only for the mint its creation names', async () => {
    const created = { ...swap, created: { out: 'B' } };
    const fresh = sim({
      accounts: { ...sim().accounts, out: { before: null, after: state('B', 95n) } },
    });
    const run2 = (answer: SolanaSimulation, intent: SwapIntent) =>
      verifySwapSimulation(port(answer), { wire: new Uint8Array(), swap: intent, minimumOut: 92n });
    expect(await run2(fresh, created)).toEqual({ ok: true, spent: 100n, received: 95n, slot: 5n });
    expect(await run2(fresh, swap)).toEqual({ ok: false, reason: 'accounts-unknown' });
    expect(await run2(fresh, { ...swap, created: { out: 'C' } })).toEqual({ ok: false, reason: 'accounts-unknown' });
  });

  it('counts the wrapped SOL funded in the transaction as held by the input account before the swap', async () => {
    const wrapped = { ...swap, created: { in: 'A' }, funded: 100n };
    const fresh = sim({ accounts: { ...sim().accounts, in: { before: null, after: state('A', 0n) } } });
    const run2 = (answer: SolanaSimulation, intent: SwapIntent) =>
      verifySwapSimulation(port(answer), { wire: new Uint8Array(), swap: intent, minimumOut: 92n });
    expect(await run2(fresh, wrapped)).toEqual({ ok: true, spent: 100n, received: 95n, slot: 5n });
    // Funded with more than the swap spends: the rest stays in the account, so the spend is not the exact amount.
    const left = sim({ accounts: { ...sim().accounts, in: { before: null, after: state('A', 40n) } } });
    expect(await run2(left, wrapped)).toEqual({ ok: false, reason: 'wrong-amount-in' });
  });
});
