import { z } from 'zod';
import type { Call, Hex } from '../decode/call.ts';
import type { Asset, BalanceChange, Grant } from './bounds.ts';
import type { SimulationPort, SimulationResult } from './verify.ts';

/** One JSON-RPC call to a chain's node; the caller supplies it (the chain transport, on its simulation channel). */
export type SimulateRpc = (
  request: Readonly<{ chain: string; method: 'eth_simulateV1'; params: readonly unknown[] }>,
) => Promise<unknown>;

/** topic0 of `Transfer(address,address,uint256)`: an ERC-20 transfer, and the form a native transfer is logged in. */
const TRANSFER = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
/** topic0 of `Approval(address,address,uint256)`: an ERC-20 allowance (three topics) or an ERC-721 approval (four). */
export const APPROVAL = '0x8c5be1e5ebec7d5bd14f71427d1e84f3dd0314c0f7b2291e5b200ac8c7c3b925';
/** topic0 of `ApprovalForAll(address,address,bool)`: an operator over every token of an ERC-721 or ERC-1155 collection. */
export const APPROVAL_FOR_ALL = '0x17307eab39ab6107e8899845ad3d59bd9653f200f220920489ca2b5937696c31';
const ZERO_ADDRESS = `0x${'0'.repeat(40)}`;
/**
 * Where a native transfer is logged from: `traceTransfers` adds it from 0xeee…eee, and a block that has the protocol's
 * own transfer logs emits the same event from 0xfff…fffe.
 */
const NATIVE_EMITTERS: ReadonlySet<string> = new Set([
  '0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee',
  '0xfffffffffffffffffffffffffffffffffffffffe',
]);

const quantity = z.string().regex(/^0x(?:0|[1-9a-f][0-9a-f]{0,62})$/);
const log = z.object({
  address: z.string().regex(/^0x[0-9a-fA-F]{40}$/),
  topics: z.array(z.string().regex(/^0x[0-9a-f]{64}$/)).max(4),
  data: z.string().regex(/^0x(?:[0-9a-f]{2})*$/),
});
const call = z.union([
  z.object({ status: z.literal('0x1'), gasUsed: quantity, logs: z.array(log).max(10_000) }),
  z.object({ status: z.literal('0x0'), gasUsed: quantity }),
]);
const answer = z
  .array(z.object({ number: quantity, calls: z.array(call).max(256) }))
  .length(1)
  .transform(([block]) => block as NonNullable<typeof block>);

const addressOf = (topic: string): string => `0x${topic.slice(26)}`;

/**
 * The simulation port over `eth_simulateV1`: the exact calls run in order as the wallet on the state after the latest
 * block, with native transfers traced into the logs and no gas charged. The wallet's balance changes are read from the
 * transfer logs the calls emitted: a token by its emitter, the native coin by the two native emitters; a transfer from
 * the wallet to itself nets to nothing. An ERC-721 transfer (four topics) is left to the decoder, which refuses a
 * position call that pays anyone else. Only what a token announces in a `Transfer` log is seen: a token that moves
 * balances silently is not, and nothing in this gate catches it: the decoder's registry of known calls is what keeps
 * an unknown token out. Allowances are read from `Approval` and `ApprovalForAll` logs, since granting one moves no
 * balance. A call that reverts makes the
 * result `reverted`, whose changes are then of no use; an answer of another shape throws, which `verifySimulation`
 * reads as unreadable. O(calls + logs).
 */
export function ethSimulatePort(rpc: SimulateRpc): SimulationPort {
  return {
    simulate: async ({ chain, from, calls }): Promise<SimulationResult> => {
      const raw = await rpc({
        chain,
        method: 'eth_simulateV1',
        params: [
          {
            blockStateCalls: [{ calls: calls.map((item) => request(from, item)) }],
            traceTransfers: true,
            validation: false,
          },
          'latest',
        ],
      });
      const block = answer.parse(raw);
      if (block.calls.length !== calls.length) throw new Error('the simulation answered for another number of calls');
      const wallet = from.toLowerCase();
      const net = new Map<Asset, bigint>();
      let gasUsed = 0n;
      let reverted = false;
      const grants: Grant[] = [];
      for (const result of block.calls) {
        gasUsed += BigInt(result.gasUsed);
        if (result.status === '0x0') {
          reverted = true;
          continue;
        }
        for (const entry of result.logs) {
          const [topic0, sender, receiver] = entry.topics;
          const grant = grantOf(entry, wallet);
          if (grant) grants.push(grant);
          if (topic0 !== TRANSFER || entry.topics.length !== 3 || sender === undefined || receiver === undefined)
            continue;
          if (entry.data.length !== 66) throw new Error('a transfer log does not carry one amount');
          const emitter = entry.address.toLowerCase();
          const asset: Asset = NATIVE_EMITTERS.has(emitter) ? 'native' : (emitter as Hex);
          const value = BigInt(entry.data);
          const delta = (addressOf(receiver) === wallet ? value : 0n) - (addressOf(sender) === wallet ? value : 0n);
          if (delta !== 0n) net.set(asset, (net.get(asset) ?? 0n) + delta);
        }
      }
      const changes: BalanceChange[] = [...net]
        .filter(([, delta]) => delta !== 0n)
        .map(([asset, delta]) => ({ asset, delta }));
      return { block: BigInt(block.number), reverted, changes, grants, gasUsed };
    },
  };
}

/**
 * The allowance a log grants from the wallet, if it is one: an `Approval` it emitted as owner (an ERC-20 with a spender
 * and an amount, or any ERC-721 approval to a non-zero address, which no confirmation binds) or an `ApprovalForAll` that
 * switches an operator on. A grant of zero revokes and is no grant. An approval of another owner is not the wallet's.
 */
function grantOf(entry: { address: string; topics: string[]; data: string }, wallet: string): Grant | undefined {
  const [topic0, owner, spender] = entry.topics;
  if (owner === undefined || spender === undefined || addressOf(owner) !== wallet) return undefined;
  const token = entry.address.toLowerCase() as Hex;
  const target = addressOf(spender) as Hex;
  if (topic0 === APPROVAL && entry.topics.length === 4)
    return target === ZERO_ADDRESS ? undefined : { kind: 'nft', token, operator: target };
  if (topic0 === APPROVAL && entry.topics.length === 3) {
    if (entry.data.length !== 66) throw new Error('an approval log does not carry one amount');
    const amount = BigInt(entry.data);
    return amount === 0n ? undefined : { kind: 'erc20', token, spender: target, amount };
  }
  if (topic0 === APPROVAL_FOR_ALL && entry.topics.length === 3) {
    if (entry.data.length !== 66) throw new Error('an approval-for-all log does not carry one flag');
    return BigInt(entry.data) === 0n ? undefined : { kind: 'nft', token, operator: target };
  }
  return undefined;
}

const request = (from: Hex, item: Call) => ({
  from,
  to: item.to,
  data: item.data,
  value: `0x${item.value.toString(16)}`,
});
