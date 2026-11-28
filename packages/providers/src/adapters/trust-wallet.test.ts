import { describe, expect, it } from 'vitest';
import { fakeDeps, fixture } from '../../tests/fakes/fetch.ts';
import { trustWalletDisplay, trustWalletToken } from './trust-wallet.ts';

const USDC = '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48';
const MINT = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const RAW = 'https://raw.githubusercontent.com/trustwallet/assets/master/blockchains';
const USDC_BASE = '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913';
const USDC_SOLANA = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';

describe('trustWalletToken', () => {
  it('reads an Ethereum token from the checksummed path of the recorded file, whatever case the caller wrote', async () => {
    const deps = fakeDeps({ body: fixture('trust-wallet-info-ethereum') });
    const { reading, cost } = await trustWalletToken(deps, 'ethereum', USDC.toLowerCase());
    expect(deps.urls).toEqual([`${RAW}/ethereum/assets/${USDC}/info.json`]);
    expect(cost).toBe(1);
    expect(reading).toEqual({
      value: { name: 'USDC', symbol: 'USDC', decimals: 6 },
      source: 'trust-wallet',
      observedAt: 1_793_000_000,
    });
  });

  it('reads a Solana mint exactly, and BSC from its own folder', async () => {
    const solana = fakeDeps({ body: fixture('trust-wallet-info-solana') });
    expect((await trustWalletToken(solana, 'solana', MINT)).reading).toMatchObject({ value: { decimals: 6 } });
    expect(solana.urls).toEqual([`${RAW}/solana/assets/${MINT}/info.json`]);
    const bsc = fakeDeps({ status: 404 });
    await trustWalletToken(bsc, 'bsc', USDC);
    expect(bsc.urls[0]).toContain('/smartchain/assets/');
  });

  it('asks nothing for a chain without a folder or for text that is not an address', async () => {
    const deps = fakeDeps({ body: fixture('trust-wallet-info-ethereum') });
    expect(await trustWalletToken(deps, 'hyperevm', USDC)).toEqual({
      reading: { unavailable: 'chain is not in the repository' },
      cost: 0,
    });
    expect(await trustWalletToken(deps, 'ethereum', '0x1234')).toEqual({
      reading: { unavailable: 'not an address' },
      cost: 0,
    });
    expect(deps.urls).toEqual([]);
  });

  it('says a token the repository does not list is unknown, and does not read one it marks abandoned', async () => {
    expect((await trustWalletToken(fakeDeps({ status: 404 }), 'ethereum', USDC)).reading).toEqual({
      unavailable: 'token not known to the provider',
    });
    const body = JSON.stringify({ name: 'Old', symbol: 'OLD', decimals: 18, status: 'abandoned' });
    expect((await trustWalletToken(fakeDeps({ body }), 'ethereum', USDC)).reading).toEqual({
      unavailable: 'provider marks the token abandoned',
    });
  });

  it('is unavailable for a limit and for a shape without decimals', async () => {
    expect((await trustWalletToken(fakeDeps({ status: 429 }), 'ethereum', USDC)).reading).toEqual({
      unavailable: 'rate limited',
    });
    const body = JSON.stringify({ name: 'x', symbol: 'x' });
    expect((await trustWalletToken(fakeDeps({ body }), 'ethereum', USDC)).reading).toEqual({
      unavailable: 'answer has an unexpected shape',
    });
  });
});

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
