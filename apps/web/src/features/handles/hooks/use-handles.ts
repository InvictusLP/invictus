import {
  type HandleKind,
  type HandleState,
  handleCheckSchema,
  type Profile,
  profileSchema,
  type Rewards,
  referralCodeClaimSchema,
  referralCodeRequestSchema,
  usernameRequestSchema,
} from '@invictus/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useDebounce } from 'use-debounce';
import { ApiError, get, post, queryKeys } from '@/api';
import { formatDay } from '@/lib/format';
import { useAccountId } from '@/providers/auth';

/** How long typing has to pause before a name is checked. */
const PAUSE_MS = 300;

const SHAPE = { username: usernameRequestSchema, code: referralCodeRequestSchema } as const;

/** The first reason a value is not a name of its kind, or null when it is one. */
export const problemOf = (kind: HandleKind, value: string) => {
  const parsed = SHAPE[kind].safeParse(kind === 'username' ? { username: value } : { code: value });
  return parsed.success ? null : (parsed.error.issues[0]?.message ?? 'Not a valid name');
};

/** The user's username (`GET /v1/me/profile`), null until they claim one. */
export const useProfile = () => {
  const account = useAccountId();
  return useQuery({
    enabled: account !== null,
    queryKey: queryKeys.profile(account ?? ''),
    queryFn: ({ signal }) => get('/v1/me/profile', profileSchema, { signal }),
    staleTime: 60_000,
  });
};

/**
 * What a claim of `value` would meet now, once typing pauses: `checking` until the API answers, null for an empty box.
 * It is a hint only: the name is the first claimer's, so a free name can still be taken before the claim reaches the
 * API, and the claim's own answer is the one that counts.
 */
export function useHandleCheck(kind: HandleKind, value: string): HandleState | 'checking' | null {
  const account = useAccountId();
  const [settled] = useDebounce(value, PAUSE_MS);
  const valid = settled !== '' && problemOf(kind, settled) === null;
  const query = useQuery({
    enabled: account !== null && valid,
    queryKey: queryKeys.handleCheck(account ?? '', kind, settled.toLowerCase()),
    queryFn: ({ signal }) =>
      get('/v1/me/handles/check', handleCheckSchema, { params: { kind, value: settled }, signal }),
    staleTime: 5_000,
    retry: false,
  });
  if (value === '') return null;
  if (problemOf(kind, value) !== null) return 'invalid';
  if (settled !== value || query.isFetching) return 'checking';
  return query.data?.state ?? null;
}

/**
 * Claims a username or a referral code. A refusal (`taken`, `reserved`, `change_cooldown`) comes back as the API's own
 * words in `error.reason`; a taken name drops its check, so the box shows it as taken from then on.
 */
export function useClaimHandle(kind: HandleKind) {
  const account = useAccountId();
  const client = useQueryClient();
  return useMutation({
    mutationFn: async (value: string) => {
      // One key to a press: a retry of the same request is answered as the first, and never takes a second name.
      const options = { idempotencyKey: `handle-${crypto.randomUUID()}` };
      if (kind === 'username') {
        const profile = await post('/v1/me/profile/username', { username: value }, profileSchema, options);
        client.setQueryData<Profile>(queryKeys.profile(account ?? ''), profile);
        return;
      }
      const claimed = await post('/v1/me/rewards/code', { code: value }, referralCodeClaimSchema, options);
      client.setQueryData<Rewards>(queryKeys.rewards(account ?? '', 'summary', {}), (before) =>
        before ? { ...before, referral: { ...before.referral, ...claimed } } : before,
      );
    },
    onSettled: () => client.invalidateQueries({ queryKey: ['me', account ?? '', 'handles', kind] }),
  });
}

/** Why a claim failed, in words the user can act on. */
export const claimProblem = (cause: unknown) =>
  cause instanceof ApiError && cause.reason ? cause.reason : 'The name could not be saved. Try again.';

/** The wait after a change, in words: a name can be changed again 30 days after it was last set. */
export const cooldownText = (at: number) =>
  `You can change it again on ${formatDay(new Date(at * 1000).toISOString().slice(0, 10)) ?? 'a later day'}`;
