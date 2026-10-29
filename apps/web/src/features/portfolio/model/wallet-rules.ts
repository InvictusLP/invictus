import { base58 } from '@scure/base';
import { isAddress, zeroAddress } from 'viem';
import type { WalletList } from '@/internal/schemas/private';
import { hasValue, isExact } from '@/lib/measured';
import { unitsText } from '@/lib/units';

// The rules every wallet action is held to, in one place, so no action can leave one out (owner, 2026-10-14: strict
// and secure validation, nothing that slips). Pure, so each rule has a test.
//
// - A wallet belongs to one family, EVM or Solana. Funds move only between wallets of the same family, and an
//   address is accepted only in the format of the chain the token is on.
// - An account holds at most five wallets of each family, made or imported.
// - An amount is never more than can be spent: the balance, less the gas reserve of a native token when the user
//   keeps one, and shared out by the number of wallets when it is distributed.
//
// A key to import is only checked for its shape here, then dropped: it is not stored, sent, logged or used to work
// anything out. Importing for real belongs to the wallet vendor behind `packages/signer`, and passes a
// maintainer's safety review (AGENTS.md, human_gate).

export type Wallet = WalletList['wallets'][number];
export type Family = Wallet['family'];
type Holding = Wallet['holdings'][number];

/** A balance of a holding, which the API sends in base units, as decimal text at its token's decimals. */
export const holdingText = (holding: Holding, field: 'amount' | 'reserved' | 'available' | 'inTransit') =>
  unitsText(holding[field], holding.token.decimals);

/** True when a balance of a holding is more than nothing; read from its base units, exactly. */
export const holdsAny = (holding: Holding, field: 'amount' | 'reserved' | 'available' | 'inTransit') =>
  BigInt(holding[field]) > 0n;

/** The most wallets of one family an account may hold, made here or imported (owner, 2026-10-14). */
export const MOST_WALLETS = 5;

const FAMILY_NAME: Record<Family, string> = { evm: 'EVM', solana: 'Solana' };

/** The family of a chain, from its CAIP-2 namespace. */
export const familyOfChain = (chain: string): Family => (chain.startsWith('solana:') ? 'solana' : 'evm');

/** The sum of decimal strings, exactly, on the largest number of places among them. */
export const sumDecimals = (values: readonly string[]): string => {
  const places = Math.max(0, ...values.map((value) => value.split('.')[1]?.length ?? 0));
  const units = values.reduce((sum, value) => {
    const [whole = '0', fraction = ''] = value.replace('-', '').split('.');
    const amount = BigInt(whole + fraction.padEnd(places, '0'));
    return sum + (value.startsWith('-') ? -amount : amount);
  }, 0n);
  const negative = units < 0n;
  const digits = (negative ? -units : units).toString().padStart(places + 1, '0');
  const text = places === 0 ? digits : `${digits.slice(0, -places)}.${digits.slice(-places)}`;
  return negative ? `-${text}` : text;
};

type Measured = Wallet['valueUsd'];

/**
 * What the holdings of a wallet are worth together: exact at asOf when every value is exact, stale at the oldest
 * source observation when any is stale, and unavailable once one has no value, so a part is never shown as the whole.
 */
export const worthOf = (holdings: readonly Pick<Holding, 'valueUsd'>[], asOf: number): Measured => {
  const values: string[] = [];
  let stale = false;
  let observedAt = Number.POSITIVE_INFINITY;
  for (const holding of holdings) {
    if (!hasValue(holding.valueUsd)) return { status: 'unavailable', reason: 'A token of these wallets has no price.' };
    values.push(holding.valueUsd.value);
    stale ||= holding.valueUsd.status === 'stale';
    observedAt = Math.min(observedAt, holding.valueUsd.observedAt);
  }
  return { status: stale ? 'stale' : 'exact', value: sumDecimals(values), observedAt: stale ? observedAt : asOf };
};

/**
 * The wallets of one family, each with only its holdings on the chains the top bar chose (owner, 2026-10-15), and
 * its worth and share counted again from those holdings. With every chain chosen, a wallet is as the API sent it.
 */
export const scopedWallets = <T extends Wallet>(
  wallets: readonly T[],
  family: Family,
  scope: { all: boolean; caips: ReadonlySet<string> },
  asOf: number,
): T[] => {
  const mine = wallets.filter((wallet) => wallet.family === family);
  if (scope.all) return mine;
  const shown = mine.map((wallet) => {
    const kept = wallet.holdings.filter((holding) => scope.caips.has(holding.token.chain));
    const valueUsd = worthOf(kept, asOf);
    // Each holding's share is of what is shown, so the shares of the chains chosen add up to 100.
    const whole = isExact(valueUsd) ? Number(valueUsd.value) : 0;
    const holdings =
      whole > 0
        ? kept.map((holding) =>
            hasValue(holding.valueUsd)
              ? { ...holding, percent: ((Number(holding.valueUsd.value) / whole) * 100).toFixed(2) }
              : holding,
          )
        : kept;
    return { ...wallet, holdings, valueUsd };
  });
  return shown;
};

/** Whether one more wallet of a family may be made or imported. */
export const canAddWallet = (wallets: readonly Pick<Wallet, 'family'>[], family: Family) =>
  wallets.filter((wallet) => wallet.family === family).length < MOST_WALLETS;

/** Why a wallet of a family cannot be added, in words, or null when it can. */
export const addProblem = (wallets: readonly Pick<Wallet, 'family'>[], family: Family) =>
  canAddWallet(wallets, family) ? null : `You already have ${MOST_WALLETS} ${FAMILY_NAME[family]} wallets`;

/** The other wallets funds may move to or from: the same family, never the wallet itself. */
export const peersOf = (wallet: Pick<Wallet, 'id' | 'family'>, wallets: readonly Wallet[]) =>
  wallets.filter((item) => item.id !== wallet.id && item.family === wallet.family);

/** A private key of an EVM wallet: 32 bytes in hex, with or without `0x`. */
const EVM_KEY = /^(0x)?[0-9a-fA-F]{64}$/;
/** A secret key of a Solana wallet: 64 bytes in base58. */
const SOLANA_KEY = /^[1-9A-HJ-NP-Za-km-z]{86,90}$/;

/** The bytes a base58 text stands for, or null when it is not base58. */
const decode58 = (text: string) => {
  try {
    return base58.decode(text);
  } catch {
    return null;
  }
};

export type KeyCheck = { family: Family; problem: null } | { family: null; problem: string };

/** Which kind of wallet a pasted key is for, or what is wrong with it, in words. */
export const checkKey = (text: string): KeyCheck => {
  const key = text.trim();
  if (EVM_KEY.test(key)) return { family: 'evm', problem: null };
  if (SOLANA_KEY.test(key) && decode58(key)?.length === 64) return { family: 'solana', problem: null };
  // A recovery phrase holds every wallet of a seed: it is not taken here, and the user is told so.
  if (key.split(/\s+/).length >= 12) return { family: null, problem: 'Paste a private key, not a recovery phrase' };
  return { family: null, problem: 'This is not a private key of an EVM or a Solana wallet' };
};

/** Whether a text is a Solana address: base58 of exactly 32 bytes. */
const isSolanaAddress = (text: string) => /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(text) && decode58(text)?.length === 32;

/**
 * What is wrong with an address to send to, in words, or null when funds can go there. It must be in the format
 * of the token's chain (an EVM address with a valid checksum when it is written in mixed case, or a Solana address
 * of 32 bytes), it must not be the address that burns funds, and it must not be the wallet sending.
 */
export const recipientProblem = (text: string, family: Family, from: string) => {
  const address = text.trim();
  if (address === '') return 'Paste the address of the recipient';
  const evm = isAddress(address, { strict: false });
  const solana = isSolanaAddress(address);
  if (family === 'evm') {
    if (solana) return 'This is a Solana address; this token is on an EVM chain';
    if (!evm) return 'This is not an EVM address';
    // Mixed case carries a checksum (EIP-55): a typo in it is caught here instead of losing the funds.
    if (!isAddress(address, { strict: true })) return 'The checksum of this address does not match: check it';
    if (address.toLowerCase() === zeroAddress) return 'This is the zero address: funds sent there are lost';
    if (address.toLowerCase() === from.toLowerCase()) return 'This is the wallet you are sending from';
    return null;
  }
  if (evm) return 'This is an EVM address; this token is on Solana';
  if (!solana) return 'This is not a Solana address';
  // 32 zero bytes: the system program, which no one holds.
  if (decode58(address)?.every((byte) => byte === 0)) return 'This is the system address: funds sent there are lost';
  if (address === from) return 'This is the wallet you are sending from';
  return null;
};

/** The places of an amount the action dialog takes: six decimals. */
const PLACES = 6;
const SCALE = 10n ** BigInt(PLACES);
const toUnits = (amount: string) => {
  const [whole = '0', fraction = ''] = amount.split('.');
  return BigInt(whole || '0') * SCALE + BigInt(fraction.padEnd(PLACES, '0').slice(0, PLACES) || '0');
};
const fromUnits = (units: bigint) => {
  const fraction = String(units % SCALE)
    .padStart(PLACES, '0')
    .replace(/0+$/, '');
  return `${units / SCALE}${fraction ? `.${fraction}` : ''}`;
};

/**
 * What is kept back of a native token so the wallet can pay for its next transactions, when the user keeps a gas
 * reserve (settings, Gas). `INFERRED`: a few transactions at an ordinary price on each chain, not measured.
 */
const RESERVE: Record<string, string> = { ETH: '0.002', BNB: '0.005', HYPE: '0.05', SOL: '0.01' };

/** The gas a native holding keeps back, in its units, or 0 for a token or with no reserve. */
export const reserveOf = (holding: Holding, keepReserve: boolean) =>
  keepReserve && holding.token.address === null ? (RESERVE[holding.token.symbol] ?? '0') : '0';

/**
 * The most of a holding that may be moved, as text of at most six decimals, never below zero: what is available (its
 * balance less what an operation in flight holds, as the API says), less the gas reserve, and shared out evenly when
 * it goes to `shares` wallets at once (rounded down). What is still arriving by a bridge is never spendable.
 */
export const spendable = (holding: Holding, keepReserve: boolean, shares = 1) => {
  const left = toUnits(holdingText(holding, 'available')) - toUnits(reserveOf(holding, keepReserve));
  return fromUnits(left > 0n ? left / BigInt(Math.max(1, shares)) : 0n);
};

/** An amount times a whole number, exactly, as text. */
export const timesAmount = (amount: string, count: number) => fromUnits(toUnits(amount) * BigInt(count));

/**
 * The chains a holding may be bridged to, across families (owner, 2026-10-14: a bridge is multichain): every other
 * chain the terminal has, of its own family or of the other, as long as the account has a wallet that can receive
 * there. Within a family the funds arrive at the same wallet; across families they need a wallet of the other.
 */
export const bridgeTargets = <T extends { caip2: string }>(
  holding: Holding,
  chains: readonly T[],
  wallets: readonly Pick<Wallet, 'family'>[],
) =>
  chains
    .filter(
      (chain) =>
        chain.caip2 !== holding.token.chain && wallets.some((wallet) => wallet.family === familyOfChain(chain.caip2)),
    )
    // The chains of the holding's own family first, so the first choice never crosses families by default.
    .sort(
      (a, b) =>
        Number(familyOfChain(a.caip2) !== familyOfChain(holding.token.chain)) -
        Number(familyOfChain(b.caip2) !== familyOfChain(holding.token.chain)),
    );

/**
 * The wallets that may receive a bridge to a chain: the sending wallet itself within its family, and across
 * families every wallet of the chain's family. An EVM address cannot receive on Solana, nor the other way round.
 */
export const bridgeReceivers = (wallet: Wallet, chain: string, wallets: readonly Wallet[]) => {
  const family = familyOfChain(chain);
  return family === wallet.family ? [wallet] : wallets.filter((item) => item.family === family);
};
