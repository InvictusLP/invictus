import { CHAINS } from '../components/identity/registry.ts';

/** Friendly URL segments are presentation only. Contracts and cache keys retain the complete CAIP-2 identity. */
export const routeChain = (caip2: string) => CHAINS.find((chain) => chain.caip2 === caip2)?.id ?? caip2;
export const chainFromRoute = (segment: string) => CHAINS.find((chain) => chain.id === segment)?.caip2 ?? segment;
