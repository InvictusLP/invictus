import { describe, expect, it } from 'vitest';
import { fakeDeps, fixture } from '../../tests/fakes/fetch.ts';
import { listedToken, readTokenList } from './token-list.ts';

const URL = 'https://tokens.example/list.json';

describe('readTokenList', () => {
  it('reads each token of the recorded Uniswap list by its chain and address, in either letter case', async () => {
    const deps = fakeDeps({ body: fixture('token-list-uniswap-default') });
    const { reading, cost } = await readTokenList(deps, URL);
    expect(deps.urls).toEqual([URL]);
    expect(cost).toBe(1);
    if ('unavailable' in reading) throw new Error(reading.unavailable);
    expect(reading).toMatchObject({ source: 'token-lists', observedAt: 1_793_000_000 });
    expect(listedToken(reading.value, 'ethereum', '0x4b948d64de1f71fcd12fb586f4c776421a35b3ee')).toEqual({
      name: '0G',
      symbol: '0G',
      decimals: 18,
      logoUrl:
        'https://coin-images.coingecko.com/coins/images/69096/large/0G_1024x1024_Circular_Outlined.png?1758637574',
    });
    expect(listedToken(reading.value, 'base', '0xC5FECC3A29FB57B5024EEC8A2239D4621E111CBE')).toMatchObject({
      symbol: '1INCH',
      decimals: 18,
    });
  });

  it('keeps tokens of other chains apart and never takes a Solana token for an EVM one', async () => {
    const { reading } = await readTokenList(fakeDeps({ body: fixture('token-list-uniswap-default') }), URL);
    if ('unavailable' in reading) throw new Error(reading.unavailable);
    expect(listedToken(reading.value, 'base', '0x4b948d64de1f71fcd12fb586f4c776421a35b3ee')).toBeUndefined();
    expect(listedToken(reading.value, 'solana', '0x4b948d64de1f71fcd12fb586f4c776421a35b3ee')).toBeUndefined();
  });

  it('keeps the first of a token listed twice and drops a logo that is not https', async () => {
    const body = JSON.stringify({
      tokens: [
        { chainId: 1, address: '0xAa', name: 'First', symbol: 'F', decimals: 6, logoURI: 'ipfs://Qm123' },
        { chainId: 1, address: '0xaa', name: 'Second', symbol: 'S', decimals: 18 },
      ],
    });
    const { reading } = await readTokenList(fakeDeps({ body }), URL);
    if ('unavailable' in reading) throw new Error(reading.unavailable);
    expect(listedToken(reading.value, 'ethereum', '0xAA')).toEqual({ name: 'First', symbol: 'F', decimals: 6 });
  });

  it.each([
    ['a list without tokens', '{"name":"x"}'],
    ['a token without decimals', '{"tokens":[{"chainId":1,"address":"0x1","name":"a","symbol":"a"}]}'],
    ['decimals past a byte', '{"tokens":[{"chainId":1,"address":"0x1","name":"a","symbol":"a","decimals":256}]}'],
    ['text that is not JSON', 'nope'],
  ])('is unavailable, with a reason, for %s', async (_name, body) => {
    expect((await readTokenList(fakeDeps({ body }), URL)).reading).toHaveProperty('unavailable');
  });

  it('is unavailable when the provider limits or fails', async () => {
    expect((await readTokenList(fakeDeps({ status: 429 }), URL)).reading).toEqual({ unavailable: 'rate limited' });
    expect((await readTokenList(fakeDeps({ status: 404 }), URL)).reading).toEqual({ unavailable: 'status 404' });
  });
});
