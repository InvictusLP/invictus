import {
  HANDLE_COOLDOWN_DAYS,
  type HandleKind,
  type HandleState,
  handleCheckQuerySchema,
  handleCheckSchema,
  profileSchema,
  referralCodeClaimSchema,
  referralCodeRequestSchema,
  usernameRequestSchema,
} from '@/internal/schemas/private';
import { error, type MockResponse, type Scenario } from './pools.ts';
import { delayOf, failed, referralLink, startingHandles } from './rewards.ts';

const DAY = 86_400;

/** Names the platform keeps for itself, as a username or a code, in any case. */
const RESERVED = new Set([
  'admin',
  'administrator',
  'api',
  'help',
  'invictus',
  'me',
  'mod',
  'moderator',
  'null',
  'official',
  'rewards',
  'root',
  'settings',
  'staff',
  'support',
  'system',
  'team',
  'undefined',
  'www',
]);

/** Names other accounts of the preview hold already, so a claim of one is refused as the API would refuse it. */
const OTHERS: Record<HandleKind, readonly string[]> = {
  username: ['satoshi', 'whale', 'degen', 'alpha', 'gm', 'lp_king'],
  code: ['moon', 'alpha', 'whale', 'degen', 'gmgm', 'satoshi'],
};

const NAME: Record<HandleKind, string> = { username: 'username', code: 'code' };
const SHAPE = { username: usernameRequestSchema, code: referralCodeRequestSchema } as const;

const dateOf = (seconds: number) =>
  new Date(seconds * 1000).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });

/**
 * The usernames and referral codes of one mock runtime, each unique and first come, first served
 * (`packages/schemas/src/private/handles.ts`). Owners are kept by the lowercase form, as the API's unique index keeps
 * them; a claim is one synchronous step here, as it is one statement there, so no second claim can come between the
 * check and the write.
 */
export function createHandles(scenario: Scenario) {
  const start = startingHandles(scenario);
  const owners: Record<HandleKind, Map<string, 'me' | 'other'>> = {
    username: new Map(OTHERS.username.map((value) => [value, 'other'])),
    code: new Map(OTHERS.code.map((value) => [value, 'other'])),
  };
  const mine: Record<HandleKind, { value: string | null; setAt: number | null }> = {
    username: { value: start.username, setAt: null },
    code: { value: start.code, setAt: null },
  };
  for (const kind of ['username', 'code'] as const) {
    const value = mine[kind].value;
    if (value) owners[kind].set(value.toLowerCase(), 'me');
  }
  // A claim sent again with its key is answered as the first time, so a retry never takes a second name.
  const answered = new Map<string, MockResponse>();

  const changeableAt = (kind: HandleKind, now: number) => {
    const setAt = mine[kind].setAt;
    const at = setAt === null ? null : setAt + HANDLE_COOLDOWN_DAYS * DAY;
    return at !== null && at > now ? at : null;
  };

  const stateOf = (kind: HandleKind, value: string): HandleState => {
    if (!SHAPE[kind].safeParse(kind === 'username' ? { username: value } : { code: value }).success) return 'invalid';
    const key = value.toLowerCase();
    if (RESERVED.has(key)) return 'reserved';
    const owner = owners[kind].get(key);
    return owner === 'me' ? 'yours' : owner === 'other' ? 'taken' : 'available';
  };

  const answerOf = (kind: HandleKind, now: number): MockResponse => {
    if (kind === 'username')
      return {
        status: 200,
        body: profileSchema.parse({
          username: mine.username.value,
          usernameChangeableAt: changeableAt('username', now),
        }),
      };
    const code = mine.code.value ?? '';
    return {
      status: 200,
      body: referralCodeClaimSchema.parse({ code, link: referralLink(code), changeableAt: changeableAt('code', now) }),
    };
  };

  const claim = (kind: HandleKind, body: unknown, key: string | undefined, now: number): MockResponse => {
    const failure = failed(scenario, `The ${NAME[kind]}`);
    if (failure) return failure;
    if (!key) return error(400, 'idempotency_key_required', 'An Idempotency-Key header is required.');
    const before = answered.get(`${kind}:${key}`);
    if (before) return before;
    const parsed = SHAPE[kind].safeParse(body);
    if (!parsed.success)
      return error(400, 'invalid_request', parsed.error.issues[0]?.message ?? `That is not a ${NAME[kind]}.`);
    const value = 'username' in parsed.data ? parsed.data.username : parsed.data.code;
    const lower = value.toLowerCase();
    const state = stateOf(kind, value);
    let answer: MockResponse;
    if (state === 'reserved') answer = error(409, 'reserved', `That ${NAME[kind]} is kept for Invictus`);
    else if (state === 'taken') answer = error(409, 'taken', `That ${NAME[kind]} was just taken by someone else`);
    // The same name in the same case changes nothing, and starts no wait.
    else if (mine[kind].value === value) answer = answerOf(kind, now);
    else {
      const until = changeableAt(kind, now);
      if (until !== null)
        answer = error(409, 'change_cooldown', `Your ${NAME[kind]} can be changed again on ${dateOf(until)}`);
      else {
        // The name given up is free at once; the new one is the user's from this moment.
        const old = mine[kind].value;
        if (old) owners[kind].delete(old.toLowerCase());
        owners[kind].set(lower, 'me');
        mine[kind] = { value, setAt: Math.floor(now) };
        answer = answerOf(kind, now);
      }
    }
    answered.set(`${kind}:${key}`, answer);
    return { ...answer, delayMs: delayOf(scenario) };
  };

  return {
    /** The referral code as it stands, for the rewards summary. */
    code: (now: number) => ({ code: mine.code.value ?? '', changeableAt: changeableAt('code', now) }),
    profile: (now: number): MockResponse => {
      const failure = failed(scenario, 'The profile');
      if (failure) return failure;
      return { ...answerOf('username', now), delayMs: delayOf(scenario) };
    },
    check: (params: URLSearchParams): MockResponse => {
      const failure = failed(scenario, 'The check');
      if (failure) return failure;
      const query = handleCheckQuerySchema.safeParse(Object.fromEntries(params));
      if (!query.success) return error(400, 'invalid_query', 'Give a kind and a value to check.');
      const { kind, value } = query.data;
      return { status: 200, body: handleCheckSchema.parse({ kind, value, state: stateOf(kind, value) }) };
    },
    claimUsername: (body: unknown, key: string | undefined, now: number) => claim('username', body, key, now),
    claimCode: (body: unknown, key: string | undefined, now: number) => claim('code', body, key, now),
  };
}
