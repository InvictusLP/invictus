import { geckoterminalTokenDisplay, trustWalletDisplay } from '@invictus/providers';
import { fixture } from './fixture.mjs';

const token = '0xabcdefabcdefabcdefabcdefabcdefabcdefabcd';
const rows = [];
const mint = '1'.repeat(32);
const gecko = {
  data: {
    attributes: {
      description: '  Pool  ',
      websites: ['http://bad.invalid', 'https://EXAMPLE.com/path'],
      twitter_handle: 'ok',
      telegram_handle: 'a/channel?start=b',
    },
  },
};
const listed = {
  description: '  Token  ',
  website: 'https://EXAMPLE.com',
  links: [
    { name: 'Twitter', url: 'https://x.com/test' },
    { name: 'Docs', url: 'https://example.com/docs' },
    { name: 'Telegram', url: 'http://bad.invalid' },
  ],
};
for (const [chain, address, g, t, status] of [
  ['base', token, gecko, listed, 200],
  ['ethereum', token, { data: { attributes: {} } }, {}, 200],
  ['bsc', token, { data: { attributes: { twitter_handle: 'a/b/c/d/e' } } }, { links: [{ name: 'bad' }] }, 200],
  ['robinhood', token, gecko, listed, 200],
  ['solana', mint, gecko, listed, 200],
  ['base', token, gecko, listed, 429],
  ['base', token, gecko, listed, 404],
  ['base', token, gecko, listed, 502],
]) {
  for (const [source, reader, body] of [
    ['gecko', geckoterminalTokenDisplay, g],
    ['trust', trustWalletDisplay, t],
  ]) {
    let request = null;
    const { reading } = await reader(
      {
        now: () => 1700000000,
        fetch: async (url, options) => {
          request = { url, types: options.contentTypes, limit: options.maxBytes };
          return { status, body: new TextEncoder().encode(JSON.stringify(body)) };
        },
      },
      chain,
      address,
    );
    rows.push({
      chain,
      address,
      body,
      source,
      status,
      request,
      expected: reading.value ?? null,
      transient: /^(rate limited|status 5)/.test(reading.unavailable ?? ''),
    });
  }
}
fixture(new URL('fixtures/display.json', import.meta.url), JSON.stringify(rows));
