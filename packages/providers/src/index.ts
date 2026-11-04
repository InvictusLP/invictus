// The public API of the package and nothing more.

export { ALLOCATION, DISABLED_BY_DEFAULT, type ProviderId, type Rule, type Source, sourcesFor } from './allocation.ts';
export { type BudgetState, dailyAllowance, mayCall, type Spend, stretchedIntervalMs } from './budget/guard.ts';
export { codexCost } from './budget/usage.ts';
export { CATALOGUE, FIELD_IDS, type FieldId, type FieldSpec, POLICIES, type Policy } from './catalogue.ts';
export { type FetchOptions, type FetchResult, GuardedFetchError, guardedFetch } from './http/guarded-fetch.ts';
export { isBlockedAddress } from './http/ip-ranges.ts';
