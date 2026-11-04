import type { TokenLookup } from '@invictus/contracts';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { TokenPicker } from './token-picker';

const address = `0x${'7'.repeat(40)}`;
const state = vi.hoisted(() => ({ values: [] as unknown[], index: 0, found: null as unknown }));
vi.mock('react', async (original) => {
  const actual = await original<typeof import('react')>();
  return {
    ...actual,
    useState: (initial: unknown) =>
      actual.useState(state.index < state.values.length ? state.values[state.index++] : initial),
  };
});
vi.mock('../hooks/use-token-list', () => ({
  useTokenList: () => ({ data: { tokens: [] }, waiting: false, isPending: false, isError: false }),
}));
vi.mock('../hooks/use-token-lookup', async (original) => ({
  ...(await original<typeof import('../hooks/use-token-lookup')>()),
  useTokenLookup: () => ({ data: state.found, isError: false }),
}));

const clear = {
  checks: [{ check: 'honeypot', risk: 'none', source: 'goplus' }],
  buyTaxPercent: { source: null, value: { status: 'unavailable', reason: 'unread' } },
  sellTaxPercent: { source: null, value: { status: 'unavailable', reason: 'unread' } },
  holders: null,
  topHoldersPercent: null,
  lockedLiquidityPercent: null,
};
const found = (checks = clear.checks): TokenLookup =>
  ({
    token: { chain: 'ethereum', address, symbol: 'NEW', name: 'New token', logo: null, decimals: 18 },
    tier: null,
    security: { status: 'exact', value: { ...clear, checks }, observedAt: 1 },
    priceUsd: { status: 'exact', value: '0.01', observedAt: 1 },
    asOf: 1,
  }) as TokenLookup;
const render = () =>
  renderToStaticMarkup(
    <TokenPicker
      chain="ethereum"
      balances={{ of: () => null } as never}
      selected={{ symbol: 'ETH', name: 'Ether', address: null, logo: null, decimals: 18, usd: null }}
      onPick={() => {}}
      onClose={() => {}}
    />,
  );

describe('a pasted address of a token off the list', () => {
  beforeEach(() => {
    state.index = 0;
  });

  it('is offered marked unverified, and is picked only once the user ticks that they understand', () => {
    state.found = found();
    state.values = [address, false];
    const unticked = render();
    expect(unticked).toContain('Unverified');
    expect(unticked).toContain('not on the Invictus list');
    expect(unticked).toMatch(/disabled="">Use NEW</);
    state.index = 0;
    state.values = [address, true];
    const ticked = render();
    expect(ticked).toContain('>Use NEW</button>');
    expect(ticked).not.toMatch(/disabled="">Use NEW</);
  });

  it('is not offered when it failed a security check', () => {
    state.found = found([{ check: 'honeypot', risk: 'danger', source: 'goplus' }]);
    state.values = [address, true];
    const html = render();
    expect(html).toContain('It failed the honeypot check, so it cannot be swapped');
    expect(html).not.toContain('Use NEW');
  });
});
