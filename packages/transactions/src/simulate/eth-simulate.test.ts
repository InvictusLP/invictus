import { describe, expect, it } from 'vitest';
import type { Call, Hex } from '../decode/call.ts';
import { ethSimulatePort, type SimulateRpc } from './eth-simulate.ts';
import { verifySimulation } from './verify.ts';

const TRANSFER = '0xddf252ad1be2c89b69c2b068fc378daafcb7c0b9fed2e0b5ec0eec6ee8bb53b6';
const WALLET: Hex = `0x${'aa'.repeat(20)}`;
const OTHER = `0x${'bb'.repeat(20)}`;
const TOKEN = `0x${'cc'.repeat(20)}`;
const NATIVE_TRACE = '0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee';
const pad = (address: string) => `0x${address.slice(2).padStart(64, '0')}`;
const amount = (value: bigint) => `0x${value.toString(16).padStart(64, '0')}`;
const transfer = (emitter: string, from: string, to: string, value: bigint) => ({
  address: emitter,
  topics: [TRANSFER, pad(from), pad(to)],
  data: amount(value),
});
const calls: Call[] = [{ to: `0x${'dd'.repeat(20)}`, data: '0x', value: 5n }];
const ok = (logs: object[], gasUsed = '0x5208') => ({ status: '0x1', returnData: '0x', gasUsed, logs });
const rpcAnswering =
  (calls: object[], asked: unknown[] = []): SimulateRpc =>
  async (request) => {
    asked.push(request);
    return [{ number: '0x37', calls }];
  };
const simulate = (rpc: SimulateRpc, list: readonly Call[] = calls) =>
  ethSimulatePort(rpc).simulate({ chain: 'eip155:8453', from: WALLET, calls: list });

describe('ethSimulatePort', () => {
  it('asks for the exact calls as the wallet, with native transfers traced and no gas charged', async () => {
    const asked: unknown[] = [];
    await simulate(rpcAnswering([ok([])], asked));
    expect(asked).toEqual([
      {
        chain: 'eip155:8453',
        method: 'eth_simulateV1',
        params: [
          {
            blockStateCalls: [{ calls: [{ from: WALLET, to: calls[0]?.to, data: '0x', value: '0x5' }] }],
            traceTransfers: true,
            validation: false,
          },
          'latest',
        ],
      },
    ]);
  });

  it('reads the wallet’s net change per asset from the transfer logs, native from either emitter', async () => {
    const result = await simulate(
      rpcAnswering([
        ok([
          transfer(TOKEN, WALLET, OTHER, 100n),
          transfer(TOKEN, OTHER, WALLET, 30n),
          transfer(NATIVE_TRACE, WALLET, OTHER, 5n),
          transfer('0xfffffffffffffffffffffffffffffffffffffffe', OTHER, WALLET, 2n),
          transfer(TOKEN, OTHER, OTHER, 9n),
          transfer(OTHER, WALLET, WALLET, 7n),
        ]),
        ok([], '0x1'),
      ]),
      [...calls, ...calls],
    );
    expect(result).toEqual({
      block: 55n,
      reverted: false,
      gasUsed: 0x5209n,
      changes: [
        { asset: TOKEN, delta: -70n },
        { asset: 'native', delta: -3n },
      ],
    });
  });

  it('leaves an NFT transfer to the decoder and reports a revert', async () => {
    const nft = { address: TOKEN, topics: [TRANSFER, pad(OTHER), pad(WALLET), amount(1n)], data: '0x' };
    expect((await simulate(rpcAnswering([ok([nft])]))).changes).toEqual([]);
    const reverted = await simulate(rpcAnswering([{ status: '0x0', returnData: '0x', gasUsed: '0x5208' }]));
    expect(reverted.reverted).toBe(true);
  });

  it.each([
    ['an answer that is not a simulation', async () => ({ nothing: true })],
    ['another number of calls', rpcAnswering([])],
    [
      'a transfer log without exactly one amount',
      rpcAnswering([ok([{ ...transfer(TOKEN, WALLET, OTHER, 1n), data: '0x' }])]),
    ],
    ['a log with a malformed address', rpcAnswering([ok([{ ...transfer(TOKEN, WALLET, OTHER, 1n), address: '0x1' }])])],
  ])('throws on %s, which verification reads as unreadable', async (_, rpc) => {
    await expect(simulate(rpc as SimulateRpc)).rejects.toThrow();
    expect(
      await verifySimulation(ethSimulatePort(rpc as SimulateRpc), {
        chain: 'eip155:8453',
        from: WALLET,
        calls,
        bounds: [],
      }),
    ).toEqual({ ok: false, reason: 'unreadable' });
  });

  it('is refused by verification when the calls take more than the bounds name', async () => {
    const rpc = rpcAnswering([ok([transfer(TOKEN, WALLET, OTHER, 100n)])]);
    const verified = await verifySimulation(ethSimulatePort(rpc), {
      chain: 'eip155:8453',
      from: WALLET,
      calls,
      bounds: [{ asset: TOKEN as Hex, maxOut: 99n, minIn: 0n }],
    });
    expect(verified).toMatchObject({ ok: false, reason: 'out-of-bounds' });
  });
});
