import { describe, expect, it } from 'vitest';
import type { Call, Hex } from '../decode/call.ts';
import { boundsFrom } from './bounds.ts';
import { type SimulationResult, verifySimulation } from './verify.ts';

const WALLET = '0x00000000000000000000000000000000000000cc' as Hex;
const TOKEN = '0x00000000000000000000000000000000000000a1' as Hex;
const calls: Call[] = [{ to: TOKEN, data: '0x12345678', value: 0n }];
const spent = { asset: TOKEN, delta: -100n };
const received = { asset: 'native' as const, delta: 7n };
const reviewed = [spent, received];
const bounds = boundsFrom(reviewed, 10_000_000n);
const result = (over: Partial<SimulationResult> = {}): SimulationResult => ({
  block: 10n,
  reverted: false,
  changes: reviewed,
  grants: [],
  gasUsed: 21_000n,
  ...over,
});

describe('verifySimulation', () => {
  it('accepts a simulation that stays inside the confirmed bounds, and asks the port for the exact calls', async () => {
    const asked: unknown[] = [];
    const outcome = await verifySimulation(
      {
        simulate: async (request) => {
          asked.push(request);
          return result();
        },
      },
      { chain: 'eip155:1', from: WALLET, calls, bounds, allowances: [] },
    );
    expect(outcome.ok).toBe(true);
    expect(asked).toEqual([{ chain: 'eip155:1', from: WALLET, calls }]);
  });

  it('refuses an outflow above an earlier duplicate cap', async () => {
    const outcome = await verifySimulation(
      { simulate: async () => result({ changes: [{ asset: TOKEN, delta: -50n }] }) },
      {
        chain: 'eip155:1',
        from: WALLET,
        calls,
        allowances: [],
        bounds: [
          { asset: TOKEN, maxOut: 10n, minIn: 0n },
          { asset: TOKEN, maxOut: 100n, minIn: 0n },
        ],
      },
    );
    expect(outcome).toMatchObject({
      ok: false,
      reason: 'out-of-bounds',
      refusal: { reason: 'outflow-over-bound', asset: TOKEN, out: 50n, maxOut: 10n },
    });
  });

  it('refuses a simulation that reverts', async () => {
    expect(
      await verifySimulation(
        { simulate: async () => result({ reverted: true }) },
        { chain: 'eip155:1', from: WALLET, calls, bounds, allowances: [] },
      ),
    ).toEqual({
      ok: false,
      reason: 'reverted',
    });
  });

  it('refuses one that differs from the review: more out, or less in', async () => {
    const more = await verifySimulation(
      { simulate: async () => result({ changes: [{ asset: TOKEN, delta: -101n }, received] }) },
      { chain: 'eip155:1', from: WALLET, calls, bounds, allowances: [] },
    );
    expect(more).toMatchObject({ ok: false, reason: 'out-of-bounds', refusal: { reason: 'outflow-over-bound' } });
    const less = await verifySimulation(
      { simulate: async () => result({ changes: [spent, { asset: 'native', delta: 6n }] }) },
      { chain: 'eip155:1', from: WALLET, calls, bounds, allowances: [] },
    );
    expect(less).toMatchObject({ ok: false, reason: 'out-of-bounds', refusal: { reason: 'inflow-under-bound' } });
  });

  it('treats an answer that is not a well-formed result as unreadable: nothing, a missing flag, a bad change', async () => {
    const answers = [
      null,
      undefined,
      'ok',
      {},
      { block: 1n, gasUsed: 1n, changes: [] },
      result({ changes: [{ asset: TOKEN, delta: 5 as never }] }),
      { ...result(), changes: 'none' },
    ];
    // A malformed asset is no result, even when the bounds would let that asset arrive: it must not pass as a valid arrival.
    answers.push(result({ changes: [spent, { asset: 'not-an-asset' as never, delta: 5n }] }));
    answers.push(result({ changes: [spent, { asset: TOKEN.toUpperCase().replace('0X', '0x') as never, delta: 5n }] }));
    for (const answer of answers)
      expect(
        await verifySimulation(
          { simulate: async () => answer as never },
          { chain: 'eip155:1', from: WALLET, calls, bounds, allowances: [] },
        ),
      ).toEqual({
        ok: false,
        reason: 'unreadable',
      });
  });

  it('still accepts a valid arrival the bounds do not name', async () => {
    const other = '0x00000000000000000000000000000000000000d4' as Hex;
    const outcome = await verifySimulation(
      { simulate: async () => result({ changes: [spent, received, { asset: other, delta: 9n }] }) },
      { chain: 'eip155:1', from: WALLET, calls, bounds, allowances: [] },
    );
    expect(outcome.ok).toBe(true);
  });

  it('fails closed when the simulation cannot be read', async () => {
    expect(
      await verifySimulation(
        { simulate: async () => Promise.reject(new Error('rpc down')) },
        { chain: 'eip155:1', from: WALLET, calls, bounds, allowances: [] },
      ),
    ).toEqual({
      ok: false,
      reason: 'unreadable',
    });
  });
});
