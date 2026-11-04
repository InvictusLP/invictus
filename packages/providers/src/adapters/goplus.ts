import type { SecurityCheck } from '@invictus/contracts';
import type { ChainSlug } from '@invictus/core';
import { chainIdOf } from '@invictus/core';
import { z } from 'zod';
import { type Answered, callJson, type Deps } from './call.ts';
import { fractionsAsPercent, type SecurityAnswer } from './security.ts';

const BASE = 'https://api.gopluslabs.io/api/v1';
const TOP_HOLDERS = 10;

/** GoPlus has no HyperEVM; it answers "main chain not supported", so no call is made. */
const SUPPORTED = ['ethereum', 'bsc', 'base', 'robinhood', 'arc', 'solana'] as const satisfies readonly ChainSlug[];
const isSupported = (chain: ChainSlug): chain is (typeof SUPPORTED)[number] => SUPPORTED.some((c) => c === chain);

const text = z.string().max(80);
const holder = z.object({ percent: text });
const envelope = <T extends z.ZodType>(entry: T) =>
  z.object({ code: z.number(), message: z.string().max(200), result: z.record(z.string().max(100), entry).nullable() });

/** Every flag is `"0"` or `"1"` on the wire; an empty text is a flag the provider did not read. */
const flag = z.enum(['0', '1', '']).optional();
const evmEntry = z.object({
  is_honeypot: flag,
  cannot_buy: flag,
  is_open_source: flag,
  is_proxy: flag,
  is_mintable: flag,
  owner_change_balance: flag,
  hidden_owner: flag,
  is_blacklisted: flag,
  transfer_pausable: flag,
  buy_tax: text.optional(),
  sell_tax: text.optional(),
  holder_count: text.optional(),
  holders: z.array(holder).max(100).optional(),
});
const authority = z.object({ status: z.enum(['0', '1']) });
const solanaEntry = z.object({
  mintable: authority.optional(),
  freezable: authority.optional(),
  metadata_mutable: authority.optional(),
  balance_mutable_authority: authority.optional(),
  transfer_fee: z.record(z.string(), z.unknown()).optional(),
  transfer_hook: z.array(z.unknown()).optional(),
  holder_count: text.optional(),
  holders: z.array(holder).max(100).optional(),
});
type Entry = z.infer<typeof evmEntry>;
type SolanaEntry = z.infer<typeof solanaEntry>;

type Check = SecurityAnswer['checks'][number];
const checkOf = (check: SecurityCheck, value: '0' | '1' | '' | undefined, riskIfSet: Check['risk']): Check[] =>
  value === '0' ? [{ check, risk: 'none' }] : value === '1' ? [{ check, risk: riskIfSet }] : [];

/** `is_open_source` is the one flag where `"1"` is the good answer. */
const invert = (value: '0' | '1' | '' | undefined) => (value === '1' ? '0' : value === '0' ? '1' : value);

/** A tax is a fraction of 1; an empty text is a tax the provider did not read. */
const tax = (value: string | undefined): string | undefined =>
  value !== undefined && /^\d+(\.\d+)?$/.test(value) ? fractionsAsPercent([value]) : undefined;

const holdersOf = (entry: Entry | SolanaEntry): Pick<SecurityAnswer, 'holders' | 'topHoldersPercent'> => {
  const holders =
    entry.holder_count !== undefined && /^\d{1,12}$/.test(entry.holder_count) ? Number(entry.holder_count) : undefined;
  const top = (entry.holders ?? []).slice(0, TOP_HOLDERS).map((h) => h.percent);
  return {
    ...(holders === undefined ? {} : { holders }),
    ...(top.length > 0 && top.every((p) => /^\d+(\.\d+)?$/.test(p))
      ? { topHoldersPercent: fractionsAsPercent(top) }
      : {}),
  };
};

const evmAnswer = (entry: Entry): SecurityAnswer => {
  const sellable =
    entry.is_honeypot === '1' || entry.cannot_buy === '1' ? '1' : (entry.is_honeypot ?? entry.cannot_buy);
  const buyTaxPercent = tax(entry.buy_tax);
  const sellTaxPercent = tax(entry.sell_tax);
  return {
    checks: [
      ...checkOf('honeypot', sellable, 'danger'),
      ...checkOf('open-source', invert(entry.is_open_source), 'caution'),
      ...checkOf('proxy', entry.is_proxy, 'caution'),
      ...checkOf('mintable', entry.is_mintable, 'caution'),
      ...checkOf('owner-can-change-balance', entry.owner_change_balance, 'danger'),
      ...checkOf('hidden-owner', entry.hidden_owner, 'danger'),
      ...checkOf('blacklist', entry.is_blacklisted, 'caution'),
      ...checkOf('transfer-pausable', entry.transfer_pausable, 'caution'),
    ],
    ...(buyTaxPercent === undefined ? {} : { buyTaxPercent }),
    ...(sellTaxPercent === undefined ? {} : { sellTaxPercent }),
    ...holdersOf(entry),
  };
};

const solanaAnswer = (entry: SolanaEntry): SecurityAnswer => ({
  checks: [
    ...checkOf('mintable', entry.mintable?.status, 'danger'),
    ...checkOf('freezable', entry.freezable?.status, 'danger'),
    ...checkOf('metadata-mutable', entry.metadata_mutable?.status, 'caution'),
    ...checkOf('owner-can-change-balance', entry.balance_mutable_authority?.status, 'danger'),
    ...(entry.transfer_fee === undefined
      ? []
      : [
          {
            check: 'transfer-fee' as const,
            risk: Object.keys(entry.transfer_fee).length > 0 ? ('caution' as const) : ('none' as const),
          },
        ]),
    ...(entry.transfer_hook === undefined
      ? []
      : [
          {
            check: 'transfer-hook' as const,
            risk: entry.transfer_hook.length > 0 ? ('caution' as const) : ('none' as const),
          },
        ]),
  ],
  ...holdersOf(entry),
});

const read = async <E>(
  deps: Deps,
  url: string,
  entry: z.ZodType<E>,
  key: string,
  answer: (entry: E) => SecurityAnswer,
): Promise<Answered<SecurityAnswer>> => {
  const fetched = await callJson(deps, url, envelope(entry));
  if ('unavailable' in fetched) return { reading: { unavailable: fetched.unavailable }, cost: 1 };
  const found = fetched.body.result?.[key];
  if (found === undefined) return { reading: { unavailable: 'token not known to the provider' }, cost: 1 };
  return { reading: { value: answer(found), source: 'goplus', observedAt: deps.now() }, cost: 1 };
};

/** One GoPlus call for one token: the contract checks, taxes and holders it carries, read by the token's address. */
export const goplusSecurity = (deps: Deps, chain: ChainSlug, address: string): Promise<Answered<SecurityAnswer>> => {
  const query = `contract_addresses=${encodeURIComponent(address)}`;
  if (chain === 'solana')
    return read(deps, `${BASE}/solana/token_security?${query}`, solanaEntry, address, solanaAnswer);
  if (!isSupported(chain))
    return Promise.resolve({ reading: { unavailable: 'chain not covered by this provider' }, cost: 0 });
  const url = `${BASE}/token_security/${chainIdOf(chain).split(':')[1]}?${query}`;
  return read(deps, url, evmEntry, address.toLowerCase(), evmAnswer);
};
