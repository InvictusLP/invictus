// The public API of the package and nothing more.

export { type FetchOptions, type FetchResult, GuardedFetchError, guardedFetch } from './http/guarded-fetch.ts';
export { isBlockedAddress } from './http/ip-ranges.ts';
