import { readFileSync } from 'node:fs';
import { toEventSelector } from 'viem';
import { describe, expect, it } from 'vitest';
import type { Call, Hex } from '../decode/call.ts';
import { APPROVAL, APPROVAL_FOR_ALL, ethSimulatePort, type SimulateRpc } from './eth-simulate.ts';
import { verifySimulation } from './verify.ts';

const TRANSFER = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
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
      grants: [],
      changes: [
        { asset: TOKEN, delta: -70n },
        { asset: 'native', delta: -3n },
      ],
    });
  });

  it('reads the payouts of a recorded position close from its own logs', async () => {
    const file = new URL('../../rust/tests/fixtures/ethereum-position-close.json', import.meta.url);
    const recorded = JSON.parse(readFileSync(file, 'utf8'));
    const result = await ethSimulatePort(rpcAnswering([ok(recorded.logs, recorded.gasUsed)])).simulate({
      chain: recorded.chain,
      from: recorded.from,
      calls,
    });
    expect(result).toMatchObject({
      grants: [],
      changes: [
        { asset: '0x77e06c9eccf2e797fd462a92b6d7642ef85b0a44', delta: 19_188_991_746n },
        { asset: '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48', delta: 52_116_745n },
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
        allowances: [],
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
      allowances: [],
      bounds: [{ asset: TOKEN as Hex, maxOut: 99n, minIn: 0n }],
    });
    expect(verified).toMatchObject({ ok: false, reason: 'out-of-bounds' });
  });

  describe('allowances', () => {
    const approval = (emitter: string, owner: string, spender: string, value: bigint) => ({
      address: emitter,
      topics: [APPROVAL, pad(owner), pad(spender)],
      data: amount(value),
    });
    const allowance = { token: TOKEN, spender: OTHER, amount: 1000n };

    it('names the topics by the standard event signatures', () => {
      expect(APPROVAL).toBe(toEventSelector('Approval(address,address,uint256)'));
      expect(APPROVAL_FOR_ALL).toBe(toEventSelector('ApprovalForAll(address,address,bool)'));
    });

    it('reads an allowance the wallet grants, whichever call in the tree emitted it, and no one else’s', async () => {
      const result = await simulate(
        rpcAnswering([
          ok([
            approval(TOKEN, WALLET, OTHER, 1000n),
            approval(TOKEN, OTHER, WALLET, 5n),
            approval(TOKEN, WALLET, OTHER, 0n),
          ]),
        ]),
      );
      expect(result.grants).toEqual([{ kind: 'erc20', token: TOKEN, spender: OTHER, amount: 1000n }]);
    });

    it('reads an NFT approval and an operator switched on as grants no confirmation binds, and a switch off as none', async () => {
      const nft = { address: TOKEN, topics: [APPROVAL, pad(WALLET), pad(OTHER), amount(7n)], data: '0x' };
      const all = (on: bigint) => ({
        address: TOKEN,
        topics: [APPROVAL_FOR_ALL, pad(WALLET), pad(OTHER)],
        data: amount(on),
      });
      const result = await simulate(rpcAnswering([ok([nft, all(1n), all(0n)])]));
      expect(result.grants).toEqual([
        { kind: 'nft', token: TOKEN, operator: OTHER },
        { kind: 'nft', token: TOKEN, operator: OTHER },
      ]);
    });

    it('is refused by verification when the calls grant an allowance that no confirmation names', async () => {
      const rpc = rpcAnswering([ok([approval(TOKEN, WALLET, OTHER, 2n ** 256n - 1n)])]);
      const verified = await verifySimulation(ethSimulatePort(rpc), {
        chain: 'eip155:8453',
        from: WALLET,
        calls,
        bounds: [],
        allowances: [],
      });
      expect(verified).toMatchObject({
        ok: false,
        reason: 'unconfirmed-allowance',
        refusal: { grant: { kind: 'erc20', token: TOKEN, spender: OTHER } },
      });
    });

    it('is accepted when the grant is the exact allowance confirmed, and refused for another amount, spender or token', async () => {
      const verify = (log: object, allowances: (typeof allowance)[]) =>
        verifySimulation(ethSimulatePort(rpcAnswering([ok([log])])), {
          chain: 'eip155:8453',
          from: WALLET,
          calls,
          bounds: [],
          allowances: allowances as never,
        });
      expect((await verify(approval(TOKEN, WALLET, OTHER, 1000n), [allowance])).ok).toBe(true);
      for (const wrong of [
        { ...allowance, amount: 999n },
        { ...allowance, spender: WALLET },
        { ...allowance, token: OTHER },
      ])
        expect((await verify(approval(TOKEN, WALLET, OTHER, 1000n), [wrong])).ok).toBe(false);
    });

    it('lets one confirmation cover one grant, not two', async () => {
      const rpc = rpcAnswering([ok([approval(TOKEN, WALLET, OTHER, 1000n), approval(TOKEN, WALLET, OTHER, 1000n)])]);
      const verified = await verifySimulation(ethSimulatePort(rpc), {
        chain: 'eip155:8453',
        from: WALLET,
        calls,
        bounds: [],
        allowances: [allowance as never],
      });
      expect(verified).toMatchObject({ ok: false, reason: 'unconfirmed-allowance' });
    });

    it('never accepts an NFT approval, and reads an answer without grants as unreadable', async () => {
      const nft = { address: TOKEN, topics: [APPROVAL, pad(WALLET), pad(OTHER), amount(7n)], data: '0x' };
      const verified = await verifySimulation(ethSimulatePort(rpcAnswering([ok([nft])])), {
        chain: 'eip155:8453',
        from: WALLET,
        calls,
        bounds: [],
        allowances: [{ token: TOKEN, spender: OTHER, amount: 7n } as never],
      });
      expect(verified).toMatchObject({ ok: false, reason: 'unconfirmed-allowance' });
      const old = await verifySimulation(
        { simulate: async () => ({ block: 1n, reverted: false, changes: [], gasUsed: 1n }) as never },
        { chain: 'eip155:8453', from: WALLET, calls, bounds: [], allowances: [] },
      );
      expect(old).toEqual({ ok: false, reason: 'unreadable' });
    });
  });
});
