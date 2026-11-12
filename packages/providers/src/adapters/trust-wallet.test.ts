import { describe, expect, it } from 'vitest';
import { fakeDeps, fixture } from '../../tests/fakes/fetch.ts';
import { trustWalletToken } from './trust-wallet.ts';

const USDC = '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48';

describe('trustWalletToken', () => {
  it("reads the token's file by its EIP-55 address and the repository's own folder", async () => {
    const deps = fakeDeps({ body: fixture('trust-wallet-info-ethereum') });
    const { reading, cost } = await trustWalletToken(deps, 'ethereum', USDC);
    expect(deps.urls).toEqual([
      'https://raw.githubusercontent.com/trustwallet/assets/master/blockchains/ethereum/assets/0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48/info.json',
    ]);
    expect(cost).toBe(0);
    expect(reading).toMatchObject({
      source: 'trust-wallet',
      observedAt: 1_793_000_000,
      value: { links: [{ label: 'centre.io', url: 'https://centre.io/usdc' }], socials: [] },
    });
    expect(reading).toMatchObject({
      value: { description: expect.stringContaining('USDC is a fully collateralized') },
    });
  });

  it('files BSC under smartchain and a Solana mint as written', async () => {
    const bsc = fakeDeps({ body: '{}' });
    await trustWalletToken(bsc, 'bsc', '0x55d398326f99059ff775485246999027b3197955');
    expect(bsc.urls[0]).toContain('/blockchains/smartchain/assets/0x55d398326f99059fF775485246999027B3197955/');
    const sol = fakeDeps({ body: '{}' });
    await trustWalletToken(sol, 'solana', 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v');
    expect(sol.urls[0]).toContain('/blockchains/solana/assets/EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v/');
  });

  it('keeps only https links and the social accounts it names, and drops the rest', async () => {
    const body = JSON.stringify({
      description: 'A token.',
      website: 'http://insecure.example',
      links: [
        { name: 'twitter', url: 'https://x.com/token' },
        { name: 'Telegram', url: 'javascript:alert(1)' },
        { name: 'github', url: 'https://github.com/token' },
      ],
    });
    const { reading } = await trustWalletToken(fakeDeps({ body }), 'base', USDC);
    expect(reading).toMatchObject({
      value: { description: 'A token.', links: [], socials: [{ label: 'X', url: 'https://x.com/token' }] },
    });
  });

  it('is unavailable with a reason, never an empty figure', async () => {
    const asked = (reply: Parameters<typeof fakeDeps>[0], chain: Parameters<typeof trustWalletToken>[1] = 'base') =>
      trustWalletToken(fakeDeps(reply), chain, USDC).then((answer) => answer.reading);
    expect(await asked({ status: 404, body: '404: Not Found' })).toEqual({
      unavailable: 'token not known to the provider',
    });
    expect(await asked({ body: JSON.stringify({ status: 'abandoned', description: 'x' }) })).toEqual({
      unavailable: 'token is not active',
    });
    expect(await asked({ body: '{}' })).toEqual({ unavailable: 'token declares nothing to display' });
    expect(await asked({ body: 'not json' })).toEqual({ unavailable: 'answer is not JSON' });
    expect(await asked({ status: 429 })).toEqual({ unavailable: 'rate limited' });
    expect(await asked({ body: '{}' }, 'arc')).toEqual({ unavailable: 'chain is not one the provider lists' });
  });

  it('makes no call for an address that is not the chain', async () => {
    const deps = fakeDeps({ body: '{}' });
    expect((await trustWalletToken(deps, 'base', '0x12')).reading).toEqual({
      unavailable: 'not a token address of the chain',
    });
    expect((await trustWalletToken(deps, 'solana', USDC)).reading).toEqual({
      unavailable: 'not a token address of the chain',
    });
    expect(deps.urls).toEqual([]);
  });
});
