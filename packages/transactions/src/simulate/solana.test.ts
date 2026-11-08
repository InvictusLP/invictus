import { describe, expect, it } from 'vitest';
import { boundsFrom } from './bounds.ts';
import { type SolanaSimulationPort, type SolanaSimulationResult, verifySolanaSimulation } from './solana.ts';

const MINT = 'So11111111111111111111111111111111111111112';
const wallet = '4Nd1mYQqzzkzb7Y8DYrzGmYV2QxqzjYiXxJPzZ3JvXgs';
const transaction = Uint8Array.of(1, 2, 3);
const ok: SolanaSimulationResult = {
  slot: 10n,
  blockHeight: 100n,
  failed: false,
  unitsConsumed: 5n,
  changes: [
    { asset: 'native', delta: -1_000n },
    { asset: MINT, delta: 500n },
  ],
};
const bounds = boundsFrom(ok.changes, 10_000_000n);
const run = (answer: unknown, lastValidBlockHeight = 150n, b = bounds) =>
  verifySolanaSimulation(
    { simulate: async () => answer as SolanaSimulationResult },
    {
      transaction,
      wallet,
      lastValidBlockHeight,
      bounds: b,
    },
  );

describe('verifySolanaSimulation', () => {
  it('passes the exact bytes to the port and accepts a simulation inside the bounds', async () => {
    const seen: Uint8Array[] = [];
    const port: SolanaSimulationPort = {
      simulate: async (request) => {
        seen.push(request.transaction);
        return ok;
      },
    };
    const result = await verifySolanaSimulation(port, { transaction, wallet, lastValidBlockHeight: 150n, bounds });
    expect(result).toEqual({ ok: true, result: ok });
    expect(seen[0]).toBe(transaction);
  });

  it('refuses a failed, unreadable or expired simulation', async () => {
    expect(await run({ ...ok, failed: true })).toEqual({ ok: false, reason: 'failed' });
    expect(await run(undefined)).toEqual({ ok: false, reason: 'unreadable' });
    expect(await run({ ...ok, changes: [{ asset: 'not a mint', delta: 1n }] })).toEqual({
      ok: false,
      reason: 'unreadable',
    });
    expect(await run({ ...ok, blockHeight: 151n })).toEqual({ ok: false, reason: 'expired' });
    const throwing = await verifySolanaSimulation(
      {
        simulate: async () => {
          throw new Error('rpc');
        },
      },
      { transaction, wallet, lastValidBlockHeight: 150n, bounds },
    );
    expect(throwing).toEqual({ ok: false, reason: 'unreadable' });
  });

  it('refuses more SOL out than confirmed, less of the mint in, and an asset the bounds do not name leaving', async () => {
    const more = await run({
      ...ok,
      changes: [
        { asset: 'native', delta: -1_001n },
        { asset: MINT, delta: 500n },
      ],
    });
    expect(more).toMatchObject({ ok: false, reason: 'out-of-bounds', refusal: { reason: 'outflow-over-bound' } });
    const less = await run({
      ...ok,
      changes: [
        { asset: 'native', delta: -1_000n },
        { asset: MINT, delta: 100n },
      ],
    });
    expect(less).toMatchObject({ ok: false, reason: 'out-of-bounds', refusal: { reason: 'inflow-under-bound' } });
    const other = await run({ ...ok, changes: [...ok.changes, { asset: wallet, delta: -1n }] });
    expect(other).toMatchObject({ ok: false, reason: 'out-of-bounds', refusal: { reason: 'unexpected-outflow' } });
  });
});
