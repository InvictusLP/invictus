// `GET /v1/me/wallets`, `POST /v1/me/wallets`, `PATCH` and `DELETE /v1/me/wallets/{id}`: the account's wallets and
// what each holds. The wallets live in the mock's memory for the session, so a wallet made, renamed or removed shows
// on the next read, as the API would answer it.
import {
  type AccountWallet,
  type Approval,
  accountWalletSchema,
  approvalPageSchema,
  approvalQuerySchema,
  type WalletList,
  walletCreateSchema,
  walletListSchema,
  walletRenameSchema,
} from '@invictus/contracts';
import { decimal } from '../data/pools.ts';
import { DECIMALS, holdingCents, issuanceOf, WALLETS } from '../data/portfolio.ts';
import { error, type MockResponse, type Scenario } from './pools.ts';

/** The most wallets of one family an account may have (contract: at most five per family). */
const MOST_PER_FAMILY = 5;

type Holding = (typeof WALLETS)[number]['holdings'][number];
type StoredWallet = Omit<AccountWallet, 'id'> & { holdings: readonly Holding[] };

const refOf = (wallet: { family: string; address: string }) => `${wallet.family}:${wallet.address}`;
const exact = <T>(value: T, at: number) => ({ status: 'exact' as const, value, observedAt: at });
const unread = (reason: string) => ({ status: 'unavailable' as const, reason });
const total = (values: readonly (bigint | null)[]) =>
  values.reduce<bigint | null>((sum, value) => (sum === null || value === null ? null : sum + value), 0n);
const share = (part: bigint | null, whole: bigint | null) =>
  part === null || whole === null || whole === 0n ? null : decimal((part * 10_000n) / whole, 2);

/** A balance drawn in millionths of a token, in the token's base units. */
const unitsOf = (micro: bigint, decimals: number) =>
  (decimals >= 6 ? micro * 10n ** BigInt(decimals - 6) : micro / 10n ** BigInt(6 - decimals)).toString();
const reservedOf = (holding: Holding) => ('reservedMicro' in holding ? (holding.reservedMicro as bigint) : 0n);
const inTransitOf = (holding: Holding) => ('inTransitMicro' in holding ? (holding.inTransitMicro as bigint) : 0n);
/** Only tokens of the registry are listed in 0.1: a token found on chain only is never shown. */
const listed = (holding: Holding) => !('listing' in holding);

/** An address the mock gives a wallet it makes: drawn from how many it made, never a real one. */
const addressFor = (family: 'evm' | 'solana', serial: number) =>
  family === 'evm'
    ? `0x${serial.toString(16).padStart(4, '0').repeat(10)}`
    : `Mock${serial.toString().padStart(4, '0')}`.padEnd(44, 'x');

const DAY = 86_400;
const UINT256_MAX = (2n ** 256n - 1n).toString();
/** Who the mock says may spend, by the order of the token in the wallet; the last one is not a known router. */
const SPENDERS = [
  { label: 'Uniswap v4 Position Manager', via: 'direct' as const },
  { label: 'Uniswap Universal Router', via: 'permit2' as const },
  { label: null, via: 'direct' as const },
];

/** What may spend the tokens of a wallet: one approval per token it holds, the largest value at risk first. */
const approvalsOf = (wallet: StoredWallet, now: number): Approval[] =>
  wallet.holdings
    .filter((holding) => holding.address !== null)
    .slice(0, SPENDERS.length)
    .map((holding, index) => {
      const decimals = DECIMALS[holding.symbol] ?? 18;
      const spender = SPENDERS[index] ?? SPENDERS[0];
      const via = wallet.family === 'solana' ? ('spl-delegate' as const) : (spender?.via ?? 'direct');
      const cents = holdingCents(holding);
      const approval: Approval = {
        chain: holding.chain,
        token: {
          chain: holding.chain,
          address: holding.address,
          symbol: holding.symbol,
          name: holding.name,
          logo: null,
          decimals,
        },
        spender: {
          address:
            wallet.family === 'solana' ? `Spend${index}`.padEnd(44, 'x') : `0x${(index + 1).toString(16).repeat(40)}`,
          label: wallet.family === 'solana' ? null : (spender?.label ?? null),
        },
        via,
        allowance: index === 0 ? UINT256_MAX : unitsOf(holding.micro, decimals),
        unlimited: index === 0,
        expiresAt: via === 'permit2' ? now + 30 * DAY : null,
        valueAtRiskUsd: exact(decimal(cents, 2), now),
        since: now - (index + 1) * 12 * DAY,
      };
      return { approval, cents };
    })
    .sort((a, b) => (a.cents === b.cents ? 0 : a.cents > b.cents ? -1 : 1))
    .map(({ approval }) => approval);

export function createWallets(scenario: Scenario) {
  let made = 0;
  const answered = new Map<string, MockResponse>();
  const wallets: StoredWallet[] =
    scenario === 'empty'
      ? []
      : WALLETS.map((wallet) => ({
          family: wallet.family,
          address: wallet.address,
          kind: wallet.kind,
          name: wallet.name,
          privyWalletId: wallet.kind === 'embedded' ? `privy-${wallet.id}` : null,
          holdings: wallet.holdings.filter(listed),
        }));
  const find = (id: string) => wallets.findIndex((wallet) => refOf(wallet) === id);
  const answerOf = (wallet: StoredWallet) => accountWalletSchema.parse({ id: refOf(wallet), ...wallet });

  return {
    /** The wallets with their holdings, for the other portfolio pages. */
    all: () => wallets,

    list(now: number): MockResponse {
      if (scenario === 'error-500') return error(500, 'internal', 'The wallets could not be read.');
      if (scenario === 'error-429') return error(429, 'rate_limited', 'Too many requests.', 30);
      const unpriced = (symbol: string) => scenario === 'degraded' && symbol === 'HYPE';
      const worth = (wallet: StoredWallet) =>
        total(wallet.holdings.map((holding) => (unpriced(holding.symbol) ? null : holdingCents(holding))));
      const everything = total(wallets.map(worth));
      const usdOf = (value: bigint | null) =>
        value === null ? unread('A token of these wallets has no price.') : exact(decimal(value, 2), now);
      const body: WalletList = {
        totalUsd: usdOf(everything),
        wallets: wallets.map((wallet) => ({
          id: refOf(wallet),
          name: wallet.name,
          kind: wallet.kind,
          family: wallet.family,
          address: wallet.address,
          valueUsd: usdOf(worth(wallet)),
          percent: share(worth(wallet), everything),
          holdings: wallet.holdings.map((holding) => {
            const decimals = DECIMALS[holding.symbol] ?? 18;
            const reserved = reservedOf(holding);
            return {
              token: {
                chain: holding.chain,
                address: holding.address,
                symbol: holding.symbol,
                name: holding.name,
                logo: null,
                decimals,
              },
              issuance: issuanceOf(holding.symbol),
              amount: unitsOf(holding.micro, decimals),
              reserved: unitsOf(reserved, decimals),
              available: unitsOf(holding.micro - reserved, decimals),
              inTransit: unitsOf(inTransitOf(holding), decimals),
              priceUsd: unpriced(holding.symbol)
                ? unread('The price of this token was not read.')
                : exact(decimal(holding.cents, 2), now),
              valueUsd: unpriced(holding.symbol)
                ? unread('The price of this token was not read.')
                : exact(decimal(holdingCents(holding), 2), now),
              percent: share(holdingCents(holding), worth(wallet)),
            };
          }),
        })),
        asOf: now,
      };
      return { status: 200, body: walletListSchema.parse(body), delayMs: scenario === 'slow' ? 1500 : 0 };
    },

    approvals(id: string, query: URLSearchParams, now: number): MockResponse {
      if (scenario === 'error-500') return error(500, 'internal', 'The approvals could not be read.');
      const wallet = wallets[find(id)];
      if (!wallet) return error(404, 'not_found', 'There is no such wallet.');
      const parsed = approvalQuerySchema.safeParse(Object.fromEntries(query));
      if (!parsed.success) return error(400, 'bad_request', 'The approvals query is not valid.');
      const { chain, limit, cursor } = parsed.data;
      // The cursor is the number of approvals already sent.
      if (cursor !== undefined && !/^\d{1,4}$/.test(cursor))
        return error(400, 'bad_request', 'The cursor is not valid.');
      const from = cursor === undefined ? 0 : Number(cursor);
      const all = approvalsOf(wallet, now).filter((approval) => chain === undefined || approval.chain === chain);
      const items = all.slice(from, from + limit);
      const nextCursor = from + limit < all.length ? String(from + limit) : null;
      return { status: 200, body: approvalPageSchema.parse({ items, nextCursor, asOf: now }) };
    },

    create(body: unknown, key?: string): MockResponse {
      const before = key ? answered.get(key) : undefined;
      if (before) return before;
      const parsed = walletCreateSchema.safeParse(body);
      if (!parsed.success) return error(400, 'bad_request', 'The wallet request is not valid.');
      const { family, name, privyWalletId } = parsed.data;
      if (wallets.filter((wallet) => wallet.family === family).length >= MOST_PER_FAMILY)
        return error(409, 'wallet_limit', `At most ${MOST_PER_FAMILY} wallets of one family.`);
      if (wallets.some((wallet) => wallet.privyWalletId === privyWalletId))
        return error(409, 'wallet_exists', 'This wallet is registered already.');
      made += 1;
      const wallet: StoredWallet = {
        family,
        address: addressFor(family, made),
        kind: 'embedded',
        name,
        privyWalletId,
        holdings: [],
      };
      wallets.push(wallet);
      const answer = { status: 201, body: answerOf(wallet) };
      if (key) answered.set(key, answer);
      return answer;
    },

    rename(id: string, body: unknown): MockResponse {
      const parsed = walletRenameSchema.safeParse(body);
      if (!parsed.success) return error(400, 'bad_request', 'A name is 1 to 40 characters.');
      const index = find(id);
      const wallet = wallets[index];
      if (!wallet) return error(404, 'not_found', 'There is no such wallet.');
      wallets[index] = { ...wallet, name: parsed.data.name };
      return { status: 200, body: answerOf(wallets[index] ?? wallet) };
    },

    remove(id: string): MockResponse {
      const index = find(id);
      if (index < 0) return error(404, 'not_found', 'There is no such wallet.');
      wallets.splice(index, 1);
      return { status: 204, body: null };
    },
  };
}
