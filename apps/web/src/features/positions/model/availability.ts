import type { QueryFunctionContext, QueryKey } from '@tanstack/react-query';
import { ApiError } from '@/api';

export const positionUnavailable = (error: unknown): error is ApiError =>
  error instanceof ApiError && error.status === 503;

const chains = (key: QueryKey) => (key[4] as { chain?: string } | undefined)?.chain?.split(',') ?? ['all'];

export async function positionRead<T>({ client, queryKey, signal }: QueryFunctionContext, request: Promise<T>) {
  try {
    return await request;
  } catch (error) {
    if (!signal.aborted && positionUnavailable(error)) {
      const scope = chains(queryKey);
      for (const query of client.getQueryCache().findAll({ queryKey: queryKey.slice(0, 2) })) {
        const key = query.queryKey;
        if (key[2] !== 'positions' && !(key[2] === 'portfolio' && key[3] === 'summary')) continue;
        if (!scope.includes('all') && !chains(key).some((chain) => chain === 'all' || scope.includes(chain))) continue;
        if (key !== queryKey) void query.cancel({ silent: true });
        query.setState({
          data: undefined,
          dataUpdatedAt: 0,
          error,
          errorUpdatedAt: Date.now(),
          status: 'error',
          fetchStatus: 'idle',
          isInvalidated: true,
        });
      }
    }
    throw error;
  }
}
