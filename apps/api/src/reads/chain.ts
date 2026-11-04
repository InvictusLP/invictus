import { type ChainSlug, slugOf } from '@invictus/core';

/** The slug the wire names a stored chain by. A stored chain without one is a deployment fault, never a guess. */
export function wireChain(caip2: string): ChainSlug {
  const slug = slugOf(caip2);
  if (!slug) throw new Error(`The stored chain ${caip2} has no slug`);
  return slug;
}
