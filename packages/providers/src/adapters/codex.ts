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

const QUERY = `query Bars($symbol: String!, $from: Int!, $to: Int!, $resolution: String!) {
  getBars(symbol: $symbol, from: $from, to: $to, resolution: $resolution, currencyCode: "USD") { t o h l c volume }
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
  volume: z.array(price).max(MAX_BARS),
});
const answer = z.object({ data: z.object({ getBars: bars.nullable(), usageData: z.unknown() }) });

/** One bar the provider priced: a decimal price and the USD volume, as text. */
export type ProviderBar = { time: number; open: string; high: string; low: string; close: string; volumeUsd: string };

/** The bars of a window, and the start of each bar the provider gave no price for (no trade, or a pool it does not know). */
export type ProviderBars = { bars: ProviderBar[]; unpriced: number[] };

/** The network id Codex uses for a CAIP-2 chain id. */
export const codexNetwork = (chain: string): string | undefined => {
  if (chain.startsWith('solana:')) return SOLANA_NETWORK;
  const id = /^eip155:(\d{1,10})$/.exec(chain)?.[1];
  return id;
};

/**
 * Codex's USD bars of one pool: `resolution` in minutes (`"60"`), the window `[from, to]` in Unix seconds. The key
 * travels only in the `Authorization` header. A null price is not a price: that bar is listed as unpriced, never
 * written as zero, and Codex does not say whether it means no trades or an unknown pool, so neither is claimed here.
 */
export const codexBars = async (
  deps: Deps,
  apiKey: string,
  query: { chain: string; pool: string; from: number; to: number; resolution: string },
): Promise<Answered<ProviderBars>> => {
  const network = codexNetwork(query.chain);
  if (network === undefined) return { reading: { unavailable: 'chain is not one the provider serves' }, cost: 0 };
  const fetched = await callJson(deps, ENDPOINT, answer, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: apiKey },
    body: JSON.stringify({
      query: QUERY,
      variables: { symbol: `${query.pool}:${network}`, from: query.from, to: query.to, resolution: query.resolution },
    }),
    numbersAsText: true,
  });
  if ('unavailable' in fetched) return { reading: { unavailable: fetched.unavailable }, cost: 1 };
  // `usageData` was parsed as numbers-as-text; the cost reader takes its own strict shape.
  const cost = codexCost({ data: { usageData: fetched.body.data.usageData } }) ?? UNREPORTED_COST;
  const found = fetched.body.data.getBars;
  if (found === null) return { reading: { unavailable: 'provider has no bars for the pool' }, cost };
  const length = found.t.length;
  if ([found.o, found.h, found.l, found.c, found.volume].some((column) => column.length !== length))
    return { reading: { unavailable: 'answer has an unexpected shape' }, cost };
  const out: ProviderBars = { bars: [], unpriced: [] };
  for (let i = 0; i < length; i++) {
    const time = Number(found.t[i]);
    const [open, high, low, close] = [found.o[i], found.h[i], found.l[i], found.c[i]].map((text) =>
      text == null ? undefined : decimalText(text),
    );
    const volume = found.volume[i] == null ? undefined : decimalText(found.volume[i] as string);
    if (open === undefined || high === undefined || low === undefined || close === undefined) {
      out.unpriced.push(time);
    } else if (volume === undefined) {
      return { reading: { unavailable: 'answer has an unexpected shape' }, cost };
    } else {
      out.bars.push({ time, open, high, low, close, volumeUsd: volume });
    }
  }
  return { reading: { value: out, source: 'codex', observedAt: deps.now() }, cost };
};
