// `GET /v1/me/rewards` and its lists: the reward tier, points, quests and referral program of the mock account, the
// people it referred, its claims, and the leaderboard (decisions D52 and D58). The rates, shares, multipliers and
// thresholds are the starting values of those decisions, which the real API reads from its settings. The account's own
// figures are generated from a fixed seed, so a screenshot reads the same every time; the named scenarios change who
// the account is (a new user, the top tier, a rank past 10,000, not listed, a claim below the minimum).
import { type Claim, claimRequestSchema, claimSchema } from '@invictus/contracts';
import {
  type ClaimPage,
  claimPageSchema,
  type LeaderboardPage,
  leaderboardPageSchema,
  type ReferredPage,
  type Rewards,
  referredPageSchema,
  rewardsSchema,
} from '@/internal/schemas/private';
import { TOKEN_CATEGORIES } from '@/internal/schemas/public';
import {
  ATTACHED_DAYS_AGO,
  DISCOUNT_DAYS,
  DISCOUNT_PERCENT,
  PLATFORM_MIN_USD,
  PLATFORM_PERCENT,
  SWAP_FEE_BPS,
  TIER_SHARE,
} from '../data/fees.ts';
import { decimal } from '../data/pools.ts';
import { createRandom } from '../data/random.ts';
import { error, type MockResponse, type Scenario } from './pools.ts';

const DAY = 86_400;
/**
 * The code made for an account that chose none (DRAFT, owner, 2026-10-24: letters and digits): eight of them, with
 * none that read alike (0 and o, 1 and l), the same for the same seed.
 */
const CODE_CHARACTERS = 'abcdefghjkmnpqrstuvwxyz23456789';
const generatedCode = (seed: number) => {
  const random = createRandom(seed);
  return Array.from({ length: 8 }, () => CODE_CHARACTERS[random.int(0, CODE_CHARACTERS.length - 1)]).join('');
};

const SEED = 20_261_014;

/**
 * ADR-0186 and ADR-0188: each tier takes 0 to 20% off the swap fee of every category and pays back 0 to 10% of the
 * user's own platform fees as cashback; the platform fee is the same at every tier.
 */
const CASHBACK = ['0', '2', '4', '6', '8', '10'];
const TIERS: Rewards['tiers'] = [
  ['Cadet', '0', '1'],
  ['Soldier', '10000', '1.25'],
  ['Sergeant', '50000', '1.5'],
  ['Lieutenant', '250000', '2'],
  ['Captain', '1000000', '2.5'],
  ['General', '5000000', '3'],
].map(([name, volumeUsd, pointsMultiplier], index) => ({
  level: index + 1,
  name: name ?? '',
  volumeUsd: volumeUsd ?? '0',
  swapFeeDiscountPercent: String(100 - (TIER_SHARE[index] ?? 100)),
  cashbackPercent: CASHBACK[index] ?? '0',
  pointsMultiplier: pointsMultiplier ?? '1',
}));

/** ADR-0188: 20% to 35% in steps of 3 points by the volume brought; 50% by partnership agreement only. */
const REFERRAL_TIERS: Rewards['referralTiers'] = [
  { level: 1, sharePercent: '20', volumeUsd: '0' },
  { level: 2, sharePercent: '23', volumeUsd: '50000' },
  { level: 3, sharePercent: '26', volumeUsd: '250000' },
  { level: 4, sharePercent: '29', volumeUsd: '1000000' },
  { level: 5, sharePercent: '32', volumeUsd: '5000000' },
  { level: 6, sharePercent: '35', volumeUsd: '20000000' },
  { level: 7, sharePercent: '50', volumeUsd: null },
];

const WALLET = '0x7a4e19c3b5d2f8a6e0c4b7d9f1a3e5c7b9d13f2c';
/** Rewards are paid on Solana only (owner, 2026-10-28), to the account's Solana wallet. */
export const PAYOUT_CHAIN = 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp';
const PAYOUT_WALLET = '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU';
/** How many accounts the leaderboard snapshot ranks. */
const RANKED = 80_000;
/** Rows of a page: the leaderboard, and the two lists of the Rewards view. */
const BOARD_PAGE = 100;
const LIST_PAGE = 10;

/** Who the mock account is in each scenario. */
type Account = {
  tier: number;
  volumeUsd: string;
  /** The account's rank in the snapshot, or null when it has no points. */
  rank: number | null;
  listed: boolean;
  referred: number;
  claims: number;
  /** Cashback and referral credit to claim, in cents. */
  claimable: [bigint, bigint];
};

const ACCOUNT: Record<'healthy' | 'new' | 'top' | 'far' | 'unlisted' | 'short', Account> = {
  healthy: {
    tier: 3,
    volumeUsd: '182400',
    rank: 4_213,
    listed: true,
    referred: 23,
    claims: 12,
    claimable: [1840n, 4125n],
  },
  new: { tier: 1, volumeUsd: '0', rank: null, listed: true, referred: 0, claims: 0, claimable: [0n, 0n] },
  top: {
    tier: 6,
    volumeUsd: '7240000',
    rank: 3,
    listed: true,
    referred: 48,
    claims: 30,
    claimable: [61240n, 88015n],
  },
  far: {
    tier: 2,
    volumeUsd: '14800',
    rank: 66_749,
    listed: true,
    referred: 2,
    claims: 1,
    claimable: [310n, 95n],
  },
  unlisted: {
    tier: 3,
    volumeUsd: '182400',
    rank: null,
    listed: false,
    referred: 23,
    claims: 12,
    claimable: [1840n, 4125n],
  },
  short: {
    tier: 3,
    volumeUsd: '182400',
    rank: 4_213,
    listed: true,
    referred: 23,
    claims: 12,
    claimable: [400n, 599n],
  },
};

const accountOf = (scenario: Scenario): Account => {
  if (scenario === 'empty' || scenario === 'rewards-new') return ACCOUNT.new;
  if (scenario === 'rewards-top') return ACCOUNT.top;
  if (scenario === 'rewards-far') return ACCOUNT.far;
  if (scenario === 'rewards-unlisted') return ACCOUNT.unlisted;
  if (scenario === 'rewards-short') return ACCOUNT.short;
  return ACCOUNT.healthy;
};

/** The failures every rewards endpoint shares. */
export const failed = (scenario: Scenario, what: string) => {
  if (scenario === 'error-500') return error(500, 'internal', `${what} could not be read.`);
  if (scenario === 'error-429') return error(429, 'rate_limited', 'Too many requests.', 30);
  return null;
};
export const delayOf = (scenario: Scenario) => (scenario === 'slow' ? 1500 : 0);

/** The points at a rank of the snapshot: they fall with the rank, so the order of the ranking is the order of points. */
const pointsAt = (rank: number) => BigInt(Math.floor(337_000_000 / rank));

/** The pseudonymous id at a rank: eight hex characters from a hash, never an address (D58). */
const idAt = (rank: number) => {
  const random = createRandom(SEED ^ Math.imul(rank, 2_654_435_761));
  return Array.from({ length: 8 }, () => random.int(0, 15).toString(16)).join('');
};
const ME_ID = 'a71c0e93';

/** The points of the account, by where they came from; the stored total is their sum. */
const pointsOf = (account: Account) => {
  if (account.rank === null && account.listed) return { total: 0n, trading: 0n, referral: 0n, quests: 0n };
  const total = pointsAt(account.rank ?? ACCOUNT.healthy.rank ?? 1);
  // The bonuses of the quests met (`questsOf`): opening 25 positions, ten referrals, and $500 of fees at the top.
  const quests = 2_500n + (account.referred >= 10 ? 5_000n : 0n) + (account === ACCOUNT.top ? 10_000n : 0n);
  const referral = (total * 22n) / 100n;
  return { total, trading: total - referral - quests, referral, quests };
};

const MASKS = ['b••••••', 't•••••••', 'a•••••', 'm•••••', 'k••••••', 'r•••', 'j•••••', 's••••••', 'e•••••', 'n••••'];

/** The referred people of the account, newest first, with the points and credit they brought; null-free and exact. */
const referredOf = (account: Account, now: number) => {
  const random = createRandom(SEED + 7);
  const points = pointsOf(account).referral;
  const rows = Array.from({ length: account.referred }, (_, index) => ({
    id: `ref-${String(index + 1).padStart(3, '0')}`,
    handle: MASKS[index % MASKS.length] ?? 'u•••',
    joinedAt: now - (3 + index * 9 + random.int(0, 6)) * DAY,
    kind: random.chance(0.75) ? ('direct' as const) : ('indirect' as const),
    // Some people joined and have not paid a fee yet: their share is a measured zero.
    weight: random.chance(0.3) ? 0n : BigInt(random.int(1, 40)),
  }));
  const weights = rows.reduce((sum, row) => sum + row.weight, 0n) || 1n;
  return rows.map(({ weight, ...row }) => ({
    ...row,
    points: ((points * weight) / weights).toString(),
    // The credit of a referral is the dollar side of the same fees: a cent for each 4 points, in the mock.
    earnedUsd: decimal((points * weight) / weights / 4n, 2),
  }));
};

/** The account's quests (D58): a goal, how far it has come, the bonus it gives once. */
const questsOf = (account: Account, now: number): Rewards['quests'] => {
  const fresh = account.rank === null && account.listed;
  return [
    {
      id: 'fees-500',
      title: 'Pay $500 in fees',
      unit: 'usd',
      goal: '500',
      progress: fresh ? '0' : account === ACCOUNT.top ? '500' : '404.08',
      bonusPoints: '10000',
      completedAt: account === ACCOUNT.top ? now - 40 * DAY : null,
    },
    {
      id: 'positions-25',
      title: 'Open 25 positions',
      unit: 'count',
      goal: '25',
      progress: fresh ? '0' : '25',
      bonusPoints: '2500',
      completedAt: fresh ? null : now - 61 * DAY,
    },
    {
      id: 'referrals-10',
      title: 'Refer 10 traders',
      unit: 'count',
      goal: '10',
      progress: String(Math.min(account.referred, 10)),
      bonusPoints: '5000',
      // Met once ten were referred; the bonus is credited the day the tenth joined.
      completedAt: account.referred >= 10 ? now - 30 * DAY : null,
    },
  ];
};

/** The names an account of a scenario starts with: a new one has a code made for it and no username yet. */
export const startingHandles = (scenario: Scenario) =>
  accountOf(scenario) === ACCOUNT.new
    ? { username: null, code: generatedCode(SEED + 29) }
    : { username: 'xplode', code: '0xplode' };

/** The page of a referral code: its link carries it as it was set, in its own case. */
export const referralLink = (code: string) => `https://invictus.app/r/${code}`;

export const rewards = (
  scenario: Scenario,
  now: number,
  handle: { code: string; changeableAt: number | null },
  claimed = false,
): MockResponse => {
  const failure = failed(scenario, 'The rewards');
  if (failure) return failure;
  const account = accountOf(scenario);
  const fresh = account === ACCOUNT.new;
  const points = pointsOf(account);
  const referred = referredOf(account, now);
  const referralEarned = referred.reduce((sum, row) => sum + BigInt(row.earnedUsd.replace('.', '')), 0n);
  // Once claimed in this session, nothing is left to claim until more is earned.
  const [cashback, referral] = claimed ? [0n, 0n] : account.claimable;
  const body: Rewards = {
    tiers: TIERS,
    swapFees: TOKEN_CATEGORIES.map((category) => ({ category, bps: SWAP_FEE_BPS[category] })),
    platformFee: { percent: String(PLATFORM_PERCENT), minimumUsd: PLATFORM_MIN_USD.toFixed(2) },
    referralTiers: REFERRAL_TIERS,
    indirectSharePercent: '2',
    // The mock user attached a referrer's code `ATTACHED_DAYS_AGO` days ago; a new account attached none.
    referredDiscount: {
      percent: String(DISCOUNT_PERCENT),
      days: DISCOUNT_DAYS,
      endsAt: fresh ? null : (Math.floor(now / DAY) - ATTACHED_DAYS_AGO + DISCOUNT_DAYS) * DAY,
    },
    rewardsCapPercent: '60',
    // ADR-0186: claims from $10.
    claimMinimumUsd: '10',
    pointRules: { pointsPerCent: '1', referralSharePercent: { direct: '100', indirect: '25' } },
    profile: { publicId: ME_ID, wallet: WALLET, listed: account.listed },
    points: {
      total: points.total.toString(),
      trading: points.trading.toString(),
      referral: points.referral.toString(),
      quests: points.quests.toString(),
    },
    earnedUsd: decimal(referralEarned + (fresh ? 0n : referralEarned / 2n), 2),
    me: fresh
      ? {
          tier: 1,
          volumeUsd: '0',
          monthVolumeUsd: '0',
          monthFeesUsd: '0',
          monthPositionEnds: 0,
          savedUsd: '0',
        }
      : {
          tier: account.tier,
          volumeUsd: account.volumeUsd,
          monthVolumeUsd: account === ACCOUNT.top ? '612000' : '41800',
          monthFeesUsd: account === ACCOUNT.top ? '702.40' : '58.70',
          monthPositionEnds: 22,
          savedUsd: account === ACCOUNT.top ? '9120.55' : '214.36',
        },
    // A code the user chose, or, on a new account that chose none, the one made for it (owner, 2026-10-24).
    referral: {
      code: handle.code,
      link: referralLink(handle.code),
      changeableAt: handle.changeableAt,
      tier: fresh ? 1 : account === ACCOUNT.top ? 4 : 2,
      volumeUsd: fresh ? '0' : account === ACCOUNT.top ? '1840000' : '143950',
      earnedUsd: decimal(referralEarned, 2),
      // ADR-0188: a beta tester starts at level 6 (35%) for 90 days from the day the seat was given.
      beta: fresh ? null : { sharePercent: '35', endsAt: now + 61 * DAY },
      userCount: referred.length,
    },
    claimable: { cashbackUsd: decimal(cashback, 2), referralUsd: decimal(referral, 2) },
    quests: questsOf(account, now),
    asOf: now,
  };
  return { status: 200, body: rewardsSchema.parse(body), delayMs: delayOf(scenario) };
};

/** A cursor of a list newest first: the time of the last row and its id, so rows of the same second keep one order. */
const LIST_CURSOR = /^(\d{1,12}):([\w-]{1,64})$/;

/** One page of a list sorted newest first, after the row a cursor names. */
const pageAfter = <T extends { id: string }>(rows: readonly T[], at: (row: T) => number, cursor: string | null) => {
  const sorted = [...rows].sort((a, b) => at(b) - at(a) || a.id.localeCompare(b.id));
  let start = 0;
  if (cursor !== null) {
    const match = LIST_CURSOR.exec(cursor);
    if (!match) return null;
    const time = Number(match[1]);
    const id = match[2] ?? '';
    start = sorted.findIndex((row) => at(row) < time || (at(row) === time && row.id.localeCompare(id) > 0));
    if (start === -1) start = sorted.length;
  }
  const page = sorted.slice(start, start + LIST_PAGE);
  const last = page.at(-1);
  const more = start + LIST_PAGE < sorted.length;
  return { rows: page, nextCursor: more && last ? `${at(last)}:${last.id}` : null };
};

export const referredPage = (scenario: Scenario, params: URLSearchParams, now: number): MockResponse => {
  const failure = failed(scenario, 'The referred people');
  if (failure) return failure;
  const page = pageAfter(referredOf(accountOf(scenario), now), (row) => row.joinedAt, params.get('cursor'));
  if (!page) return error(400, 'bad_request', 'The cursor is not valid.');
  const body: ReferredPage = page;
  return { status: 200, body: referredPageSchema.parse(body), delayMs: delayOf(scenario) };
};

const STATES = ['paid', 'paid', 'paid', 'unknown', 'paid'] as const;

export const claimPage = (
  scenario: Scenario,
  params: URLSearchParams,
  now: number,
  made: readonly Claim[] = [],
): MockResponse => {
  const failure = failed(scenario, 'The claims');
  if (failure) return failure;
  const random = createRandom(SEED + 13);
  const claims = Array.from({ length: accountOf(scenario).claims }, (_, index) => {
    const state = index === 0 ? ('pending' as const) : (STATES[index % STATES.length] ?? 'paid');
    const hash = `0x${Array.from({ length: 64 }, () => random.int(0, 15).toString(16)).join('')}`;
    return {
      id: `claim-${String(index + 1).padStart(3, '0')}`,
      at: now - (3 + index * 29) * DAY,
      amountUsd: decimal(BigInt(random.int(2_500, 9_800)), 2),
      chain: PAYOUT_CHAIN,
      wallet: PAYOUT_WALLET,
      state,
      txHash: state === 'paid' ? hash : null,
    };
  });
  const page = pageAfter([...made, ...claims], (row) => row.at, params.get('cursor'));
  if (!page) return error(400, 'bad_request', 'The cursor is not valid.');
  const body: ClaimPage = page;
  return { status: 200, body: claimPageSchema.parse(body), delayMs: delayOf(scenario) };
};

/**
 * A page of the leaderboard snapshot: the rows after the rank the cursor names. The snapshot was taken at the top of
 * the hour; the empty scenario has no snapshot rows yet. The account is in the ranking at its stored rank, unless it
 * left it or has no points.
 */
export const leaderboardPage = (scenario: Scenario, params: URLSearchParams, now: number): MockResponse => {
  const failure = failed(scenario, 'The leaderboard');
  if (failure) return failure;
  const account = accountOf(scenario);
  const ranked = scenario === 'empty' ? 0 : RANKED;
  const cursor = params.get('cursor');
  if (cursor !== null && !/^\d{1,9}$/.test(cursor)) return error(400, 'bad_request', 'The cursor is not valid.');
  const after = cursor === null ? 0 : Number(cursor);
  const rows = Array.from({ length: Math.max(0, Math.min(BOARD_PAGE, ranked - after)) }, (_, index) => {
    const rank = after + index + 1;
    const random = createRandom(SEED + rank);
    const total = pointsAt(rank);
    const trading = (total * BigInt(random.int(78, 99))) / 100n;
    const referral = random.chance(0.3) ? 0n : ((total - trading) * BigInt(random.int(20, 95))) / 100n;
    const mine = rank === account.rank && account.listed;
    // The account's own row carries its stored points, the same as its summary.
    const own = mine ? pointsOf(account) : null;
    return {
      rank,
      id: mine ? ME_ID : idAt(rank),
      tier: mine ? account.tier : Math.max(1, 6 - Math.floor(Math.log10(rank))),
      total: total.toString(),
      trading: (own?.trading ?? trading).toString(),
      referral: (own?.referral ?? referral).toString(),
    };
  });
  const last = rows.at(-1);
  const body: LeaderboardPage = {
    rows,
    size: BOARD_PAGE,
    nextCursor: last && last.rank < ranked ? String(last.rank) : null,
    asOf: Math.floor(now / 3600) * 3600,
    me: {
      id: ME_ID,
      rank: account.listed ? account.rank : null,
      total: pointsOf(account).total.toString(),
      listed: account.listed,
    },
  };
  return { status: 200, body: leaderboardPageSchema.parse(body), delayMs: delayOf(scenario) };
};

/**
 * `POST /v1/me/rewards/claims`: the whole claimable amount, paid on Solana to the account's Solana wallet. The mock
 * keeps the claims of the session, so the list and the balance show them on the next read.
 */
export function createClaims(scenario: Scenario) {
  const made: Claim[] = [];
  const answered = new Map<string, MockResponse>();
  return {
    made: () => made,
    claimed: () => made.length > 0,
    create(body: unknown, key: string | undefined, now: number): MockResponse {
      const before = key === undefined ? undefined : answered.get(key);
      if (before) return before;
      const parsed = claimRequestSchema.safeParse(body);
      if (!parsed.success) return error(400, 'bad_request', 'The claim request is not valid.');
      if (parsed.data.chain !== PAYOUT_CHAIN) return error(409, 'payout_chain', 'Rewards are paid on Solana.');
      const [cashback, referral] = made.length > 0 ? [0n, 0n] : accountOf(scenario).claimable;
      if (cashback + referral === 0n) return error(409, 'nothing_to_claim', 'There is nothing to claim now.');
      const claim = claimSchema.parse({
        id: `claim-new-${made.length + 1}`,
        at: Math.floor(now),
        amountUsd: decimal(cashback + referral, 2),
        chain: PAYOUT_CHAIN,
        wallet: PAYOUT_WALLET,
        state: 'pending',
        txHash: null,
      });
      made.unshift(claim);
      const answer = { status: 201, body: claim };
      if (key !== undefined) answered.set(key, answer);
      return answer;
    },
  };
}
