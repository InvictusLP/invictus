import { walletListSchema } from '@invictus/contracts';
import { expect, it } from 'vitest';
import { USD } from '@/lib/fx';
import { BUILD_EPOCH } from '../../../../mocks/config';
import { createMockRuntime } from '../../../../mocks/runtime';
import { moveSpec } from './wallets-tab';

const runtime = createMockRuntime({ scenario: 'healthy', epoch: BUILD_EPOCH, frozen: true });
const { wallets } = walletListSchema.parse(runtime.request('/v1/me/wallets').body);
const first = wallets.find((wallet) => wallet.family === 'evm' && wallet.holdings.length > 0);
if (!first?.holdings[0]) throw new Error('the mock has no EVM holding');
const holding = first.holdings[0];

it.each(['', ' ', '0', '00', '0.000000', '-1', 'invalid'])(
  'blocks wallet moves when amount %j would produce no move',
  (amount) => {
    const peer = { ...first, id: 'evm:0xpeer', address: `0x${'2'.repeat(40)}` };
    for (const kind of ['send', 'transfer', 'distribute', 'bridge'] as const) {
      const spec = moveSpec(kind, first, [first, peer], false, USD);
      const values = { asset: '0', amount, to: peer.address };
      expect(spec.blocked?.(values)).not.toBeNull();
      expect(spec.operation(values)).toEqual([]);
    }
  },
);

it.each([0, 2, 6, 18])('blocks wallet moves with more than %i token decimals', (decimals) => {
  const wallet = { ...first, holdings: [{ ...holding, token: { ...holding.token, decimals } }] };
  const peer = { ...wallet, id: 'evm:0xpeer', address: `0x${'2'.repeat(40)}` };
  const precision = `${holding.token.symbol} supports at most ${decimals} decimal places`;
  for (const kind of ['send', 'transfer', 'distribute', 'bridge'] as const) {
    const spec = moveSpec(kind, wallet, [wallet, peer], false, USD);
    const values = { asset: '0', amount: `1.${'0'.repeat(decimals)}1`, to: peer.address };
    expect(spec.blocked?.(values)).toBe(precision);
    expect(spec.operation(values)).toEqual([]);
  }
  const spec = moveSpec('send', wallet, [wallet, peer], false, USD);
  const values = { asset: '0', amount: decimals ? `1.${'0'.repeat(decimals - 1)}1` : '1', to: peer.address };
  expect(spec.blocked?.(values)).toBeNull();
  expect(spec.operation(values)).toMatchObject({
    kind: 'send',
    amount: decimals ? (10n ** BigInt(decimals) + 1n).toString() : '1',
  });
});
