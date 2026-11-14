import { z } from 'zod';
import { codexCost } from '../budget/usage.ts';
import { type Answered, callJson, type Deps } from './call.ts';

const ENDPOINT = 'https://graph.codex.io/graphql';
/** Codex's network id for Solana; an EVM chain's id is its chain id. */
const SOLANA_NETWORK = '1399811149';
/** Bars one answer may hold: a day of minute bars, with room. */
const MAX_BARS = 2_000;
/** Compute units charged when an answer reports none: above what an hourly window cost when recorded (4). */
const UNREPORTED_COST = 5;

/** `quoteToken` names the token whose price the bars give, in units of the other: `token0` is token1 per token0. */
const QUERY = `query Bars($symbol: String!, $pair: String!, $from: Int!, $to: Int!, $resolution: String!) {
  pairMetadata(pairId: $pair) { token0 { address } token1 { address } }
  getBars(symbol: $symbol, from: $from, to: $to, resolution: $resolution, currencyCode: "TOKEN", quoteToken: %SIDE%) { t o h l c }
  usageData { total { computeUnits } }
}`;

/** Codex writes a price as a JSON number, which can come out as `1e-7`; the text is read as written and expanded. */
const NUMBER = /^(\d{1,30})(?:\.(\d{1,30}))?(?:[eE]([+-]?\d{1,3}))?$/;
const decimalText = (text: string): string | undefined => {
  const match = NUMBER.exec(text);
  if (!match) return undefined;
  const [, whole = '', fraction = '', exponent = '0'] = match;
  const shift = Number(exponent);
  const digits = `${whole}${fraction}`;
  const point = whole.length + shift;
  const plain =
    point <= 0
      ? `0.${'0'.repeat(-point)}${digits}`
      : point >= digits.length
        ? `${digits}${'0'.repeat(point - digits.length)}`
        : `${digits.slice(0, point)}.${digits.slice(point)}`;
  const [head = '0', tail = ''] = plain.split('.');
  const integer = head.replace(/^0+(?=\d)/, '');
  const trimmed = tail.replace(/0+$/, '');
  return trimmed === '' ? integer : `${integer}.${trimmed}`;
};

const price = z.string().nullable();
const bars = z.object({
  t: z.array(z.string().regex(/^\d{1,10}$/)).max(MAX_BARS),
  o: z.array(price).max(MAX_BARS),
  h: z.array(price).max(MAX_BARS),
  l: z.array(price).max(MAX_BARS),
  c: z.array(price).max(MAX_BARS),
});
const address = z.string().min(1).max(64);
const answer = z.object({
  data: z
    .object({
      pairMetadata: z.object({ token0: z.object({ address }), token1: z.object({ address }) }),
      getBars: bars.nullable(),
      usageData: z.unknown(),
    })
    .nullable(),
  errors: z.array(z.object({ extensions: z.object({ code: z.string().max(64).optional() }).optional() })).optional(),
});

/** One POST to Codex: the key in the header only, the arguments in variables, numbers read as the text Codex wrote. */
const ask = <T>(deps: Deps, apiKey: string, schema: z.ZodType<T>, query: string, variables: Record<string, unknown>) =>
  callJson(deps, ENDPOINT, schema, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: apiKey },
    body: JSON.stringify({ query, variables }),
    numbersAsText: true,
  });

/** One bar the provider priced: the price of the pool's token0 in token1 as decimal text, at the pool's orientation. */
export type ProviderBar = { time: number; open: string; high: string; low: string; close: string };

/** The bars of a window, and the start of each bar the provider gave no price for (no trade, or a pool it does not know). */
export type ProviderBars = { bars: ProviderBar[]; unpriced: number[] };

/** The network id Codex uses for a CAIP-2 chain id. */
export const codexNetwork = (chain: string): string | undefined => {
  if (chain.startsWith('solana:')) return SOLANA_NETWORK;
  const id = /^eip155:(\d{1,10})$/.exec(chain)?.[1];
  return id;
};

const sameAddress = (chain: string, a: string, b: string): boolean =>
  chain.startsWith('eip155:') ? a.toLowerCase() === b.toLowerCase() : a === b;

type BarsQuery = {
  chain: string;
  pool: string;
  /** The pool's own token0 and token1, as the registry holds them: the orientation the bars are returned in. */
  token0: string;
  token1: string;
  from: number;
  to: number;
  resolution: string;
};

/**
 * Codex's price bars of one pool in the pool's own orientation (token1 per token0): `resolution` in minutes (`"60"`),
 * the window `[from, to]` in Unix seconds. The orientation is never inferred from a price: the answer names the pool's
 * two tokens, which are matched to the registry's token0 and token1. In the same order the bars are taken as asked; in
 * the other order the question is asked again for the other token; if the two addresses are not the pool's, nothing is
 * returned. The key travels only in the `Authorization` header. A null price is not a price: that bar is listed as
 * unpriced, never written as zero, and Codex does not say whether it means no trades, so none is claimed here.
 */
export const codexBars = async (
  deps: Deps,
  apiKey: string,
  query: BarsQuery,
  side: 'token0' | 'token1' = 'token0',
): Promise<Answered<ProviderBars>> => {
  const network = codexNetwork(query.chain);
  if (network === undefined) return { reading: { unavailable: 'chain is not one the provider serves' }, cost: 0 };
  const symbol = `${query.pool}:${network}`;
  const fetched = await ask(deps, apiKey, answer, QUERY.replace('%SIDE%', side), {
    symbol,
    pair: symbol,
    from: query.from,
    to: query.to,
    resolution: query.resolution,
  });
  if ('unavailable' in fetched) return { reading: { unavailable: fetched.unavailable }, cost: 1 };
  const { data, errors } = fetched.body;
  if (data === null) {
    const known = errors?.every((error) => error.extensions?.code !== 'NOT_FOUND') ?? true;
    return {
      reading: { unavailable: known ? 'answer has an unexpected shape' : 'provider does not know the pool' },
      cost: 1,
    };
  }
  // `usageData` was parsed as numbers-as-text; the cost reader takes its own strict shape.
  const cost = codexCost({ data: { usageData: data.usageData } }) ?? UNREPORTED_COST;
  const { token0, token1 } = data.pairMetadata;
  const asRegistry =
    sameAddress(query.chain, token0.address, query.token0) && sameAddress(query.chain, token1.address, query.token1);
  const swapped =
    sameAddress(query.chain, token0.address, query.token1) && sameAddress(query.chain, token1.address, query.token0);
  if (!asRegistry && !swapped) return { reading: { unavailable: 'provider tokens are not the pool’s' }, cost };
  // The answer's token0 is the pool's token0 (as asked: token0), or its token1 (the pool's token0 is then the other).
  if ((side === 'token0') !== asRegistry) {
    if (side === 'token1') return { reading: { unavailable: 'provider changed the order of the pool’s tokens' }, cost };
    const again = await codexBars(deps, apiKey, query, 'token1');
    return { reading: again.reading, cost: cost + again.cost };
  }
  const found = data.getBars;
  if (found === null) return { reading: { unavailable: 'provider has no bars for the pool' }, cost };
  const length = found.t.length;
  if ([found.o, found.h, found.l, found.c].some((column) => column.length !== length))
    return { reading: { unavailable: 'answer has an unexpected shape' }, cost };
  const out: ProviderBars = { bars: [], unpriced: [] };
  for (let i = 0; i < length; i++) {
    const time = Number(found.t[i]);
    const [open, high, low, close] = [found.o[i], found.h[i], found.l[i], found.c[i]].map((text) =>
      text == null ? undefined : decimalText(text),
    );
    if (open === undefined || high === undefined || low === undefined || close === undefined) out.unpriced.push(time);
    else out.bars.push({ time, open, high, low, close });
  }
  return { reading: { value: out, source: 'codex', observedAt: deps.now() }, cost };
};

const STATS_QUERY = `query Stats($pair: String!, $network: Int!, $timestamp: Int!) {
  getDetailedPairStats(pairAddress: $pair, networkId: $network, durations: [day1], bucketCount: 1, timestamp: $timestamp) {
    stats_day1 { start end statsNonCurrency { buyers { currentValue } sellers { currentValue } } }
  }
  usageData { total { computeUnits } }
}`;
const count = z
  .string()
  .regex(/^\d{1,12}$/)
  .transform(Number);
const stats = z.object({
  data: z.object({
    getDetailedPairStats: z
      .object({
        stats_day1: z
          .object({
            start: z
              .string()
              .regex(/^\d{1,10}$/)
              .transform(Number),
            end: z
              .string()
              .regex(/^\d{1,10}$/)
              .transform(Number),
            statsNonCurrency: z.object({
              buyers: z.object({ currentValue: count }),
              sellers: z.object({ currentValue: count }),
            }),
          })
          .nullable(),
      })
      .nullable(),
    usageData: z.unknown(),
  }),
});

/** The unique wallets that bought and the unique wallets that sold in a window of a day, as Codex counts them. */
export type PairTraders = { buyers: number; sellers: number; start: number; end: number };

/**
 * Codex's day of trading for one pool at `timestamp` (Unix seconds): unique buyers and unique sellers. Codex counts the
 * two sides apart, so a wallet that did both is in each and the number of unique traders is not known from it: it lies
 * between the larger side and their sum, and no total is given here.
 */
export const codexTraders = async (
  deps: Deps,
  apiKey: string,
  query: { chain: string; pool: string; timestamp: number },
): Promise<Answered<PairTraders>> => {
  const network = codexNetwork(query.chain);
  if (network === undefined) return { reading: { unavailable: 'chain is not one the provider serves' }, cost: 0 };
  const fetched = await ask(deps, apiKey, stats, STATS_QUERY, {
    pair: query.pool,
    network: Number(network),
    timestamp: query.timestamp,
  });
  if ('unavailable' in fetched) return { reading: { unavailable: fetched.unavailable }, cost: 1 };
  const cost = codexCost({ data: { usageData: fetched.body.data.usageData } }) ?? UNREPORTED_COST;
  const day = fetched.body.data.getDetailedPairStats?.stats_day1;
  if (!day) return { reading: { unavailable: 'provider has no figures for the pool' }, cost };
  const { buyers, sellers } = day.statsNonCurrency;
  return {
    reading: {
      value: { buyers: buyers.currentValue, sellers: sellers.currentValue, start: day.start, end: day.end },
      source: 'codex',
      observedAt: deps.now(),
    },
    cost,
  };
};

const TOKEN_QUERY = `query Token($address: String!, $network: Int!) {
  token(input: { address: $address, networkId: $network }) {
    address name symbol decimals createdAt info { description imageThumbUrl } launchpad { launchpadName }
  }
  usageData { total { computeUnits } }
}`;
const token = z.object({
  data: z
    .object({
      token: z
        .object({
          address,
          name: z.string().min(1).max(100),
          symbol: z.string().min(1).max(40),
          decimals: z
            .string()
            .regex(/^\d{1,3}$/)
            .transform(Number)
            .pipe(z.int().max(255)),
          createdAt: z
            .string()
            .regex(/^\d{1,10}$/)
            .transform(Number)
            .nullable(),
          info: z
            .object({ description: z.string().max(2_000).nullable(), imageThumbUrl: z.string().max(500).nullable() })
            .nullable(),
          launchpad: z.object({ launchpadName: z.string().min(1).max(80).nullable() }).nullable(),
        })
        .nullable(),
      usageData: z.unknown(),
    })
    .nullable(),
  errors: z.array(z.object({ extensions: z.object({ code: z.string().max(64).optional() }).optional() })).optional(),
});

/**
 * What Codex says of a token. `createdAt` is the token's own creation time in Unix seconds; `imageUrl` is a source to
 * re-host, never to show. Text is untrusted. A figure Codex does not give is left out.
 */
export type CodexToken = {
  name: string;
  symbol: string;
  decimals: number;
  createdAt?: number;
  description?: string;
  imageUrl?: string;
  launchpad?: string;
};

/**
 * Codex's record of one token, the fallback for display and for when the token was created. The answer's address must
 * be the one asked for, so a lookalike is never taken for the token. One call; its cost is what the answer reports.
 */
export const codexToken = async (
  deps: Deps,
  apiKey: string,
  query: { chain: string; address: string },
): Promise<Answered<CodexToken>> => {
  const network = codexNetwork(query.chain);
  if (network === undefined) return { reading: { unavailable: 'chain is not one the provider serves' }, cost: 0 };
  const fetched = await ask(deps, apiKey, token, TOKEN_QUERY, { address: query.address, network: Number(network) });
  if ('unavailable' in fetched) return { reading: { unavailable: fetched.unavailable }, cost: 1 };
  const { data, errors } = fetched.body;
  if (data === null || data.token === null) {
    const unknown = errors?.some((error) => error.extensions?.code === 'NOT_FOUND') ?? false;
    return {
      reading: { unavailable: unknown ? 'provider does not know the token' : 'answer has an unexpected shape' },
      cost: 1,
    };
  }
  const cost = codexCost({ data: { usageData: data.usageData } }) ?? UNREPORTED_COST;
  const found = data.token;
  if (!sameAddress(query.chain, found.address, query.address))
    return { reading: { unavailable: 'provider answered another token' }, cost };
  const imageUrl = found.info?.imageThumbUrl?.startsWith('https://') ? found.info.imageThumbUrl : undefined;
  const value: CodexToken = {
    name: found.name,
    symbol: found.symbol,
    decimals: found.decimals,
    ...(found.createdAt === null ? {} : { createdAt: found.createdAt }),
    ...(found.info?.description ? { description: found.info.description } : {}),
    ...(imageUrl === undefined ? {} : { imageUrl }),
    ...(found.launchpad?.launchpadName ? { launchpad: found.launchpad.launchpadName } : {}),
  };
  return { reading: { value, source: 'codex', observedAt: deps.now() }, cost };
};
