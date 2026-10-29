// The token registry's shapes are the contract's (`@invictus/contracts`); this file keeps the web's old import path
// alive until every importer uses the contract directly.
import type { TOKEN_TIERS, tokenListQuerySchema } from '@invictus/contracts';
import type { z } from 'zod';

export {
  type RegistryToken,
  registryTokenSchema,
  TOKEN_LIST_LIMIT,
  TOKEN_QUERY_LENGTH,
  TOKEN_TIERS,
  type TokenList,
  tokenListQuerySchema,
  tokenListSchema,
} from '@invictus/contracts';
export type TokenListQuery = z.infer<typeof tokenListQuerySchema>;
export type TokenTier = (typeof TOKEN_TIERS)[number];
