// The search shapes are the contract's (`@invictus/contracts`); this file keeps the web's old import path alive until
// every importer uses the contract directly.
import type { SearchResult } from '@invictus/contracts';

export { SEARCH_QUERY_LENGTH, type SearchResult, searchQuerySchema, searchResultSchema } from '@invictus/contracts';
export type SearchHit = SearchResult['pools'][number];
