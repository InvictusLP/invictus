import { describe, expect, it } from 'vitest';
import { fakeDeps, fixture } from '../../tests/fakes/fetch.ts';
import { trustWalletDisplay } from './trust-wallet.ts';

const USDC_BASE = '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913';
const USDC_SOLANA = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';

describe('trustWalletDisplay', () => {
  it('reads the description, website and links, asking by the checksummed address', async () => {
    const deps = fakeDeps({ body: fixture('trust-wallet-info-base') });
    const { reading, cost } = await trustWalletDisplay(deps, 'base', USDC_BASE.toLowerCase());
    expect(deps.urls).toEqual([
      `https://raw.githubusercontent.com/trustwallet/assets/master/blockchains/base/assets/${USDC_BASE}/info.json`,
    ]);
    expect(cost).toBe(1);
    expect(reading).toMatchObject({ source: 'trust-wallet', observedAt: 1_793_000_000 });
    const value = 'value' in reading ? reading.value : undefined;
    expect(value?.description).toContain('USDC is a fully collateralized');
    expect(value?.links[0]).toEqual({ label: 'centre.io', url: 'https://centre.io/usdc' });
    expect(value?.links.map((link) => link.label)).toContain('github');
  });

  it('puts the social accounts of a Solana token apart and asks by the mint', async () => {
    const deps = fakeDeps({ body: fixture('trust-wallet-info-solana') });
    const { reading } = await trustWalletDisplay(deps, 'solana', USDC_SOLANA);
    expect(deps.urls[0]).toContain(`/blockchains/solana/assets/${USDC_SOLANA}/info.json`);
    const value = 'value' in reading ? reading.value : undefined;
    expect(value?.socials).toEqual([
      { label: 'Telegram', url: 'https://t.me/stakingfacilities' },
      { label: 'X', url: 'https://x.com/solanabeach_io' },
    ]);
  });

  it('drops a link that is not https and says nothing is declared when nothing is left', async () => {
    const body = JSON.stringify({ website: 'http://example.com', links: [{ name: 'x', url: 'javascript:alert(1)' }] });
    expect((await trustWalletDisplay(fakeDeps({ body }), 'base', USDC_BASE)).reading).toEqual({
      unavailable: 'token declares nothing to display',
    });
  });

  it('asks nothing for a chain it does not cover or a bad address', async () => {
    const deps = fakeDeps({ body: '{}' });
    expect(await trustWalletDisplay(deps, 'hyperevm', USDC_BASE)).toEqual({
      reading: { unavailable: 'chain not covered by the provider' },
      cost: 0,
    });
    expect((await trustWalletDisplay(deps, 'base', 'nope')).reading).toEqual({ unavailable: 'not an address' });
    expect(deps.urls).toEqual([]);
  });

  it('is unavailable for a token it does not list, a limit and a wrong shape', async () => {
    expect((await trustWalletDisplay(fakeDeps({ status: 404 }), 'base', USDC_BASE)).reading).toEqual({
      unavailable: 'token not known to the provider',
    });
    expect((await trustWalletDisplay(fakeDeps({ status: 429 }), 'base', USDC_BASE)).reading).toEqual({
      unavailable: 'rate limited',
    });
    expect((await trustWalletDisplay(fakeDeps({ body: '[]' }), 'base', USDC_BASE)).reading).toEqual({
      unavailable: 'answer has an unexpected shape',
    });
  });
});
