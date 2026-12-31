import { QueryClient, QueryObserver } from '@tanstack/react-query';
import { expect, it } from 'vitest';
import { ApiError, newestFirst, queryKeys } from '@/api';
import { newestPositions, positionRead } from './availability';

const positions = queryKeys.positions('a');
const summary = (chain: string) => queryKeys.portfolio('a', 'summary', { chain, period: '7d' });
const refused = new ApiError('server', { status: 503 });
const warm = { positions: ['one', 'two'], asOf: 100 };

it('clears a warm page, disabled readers and overlapping totals without reviving late answers', async () => {
  const client = new QueryClient();
  client.setQueryData(positions, warm);
  client.setQueryData(summary('all'), { value: '90' });
  client.setQueryData(summary('base'), { value: '70' });
  const kept = [queryKeys.wallets('a'), queryKeys.replay('a', 'one'), queryKeys.positions('b'), summary('solana')];
  for (const key of kept) client.setQueryData(key, 'unchanged');
  const listener = new QueryObserver(client, { queryKey: positions, enabled: false });
  const stop = listener.subscribe(() => {});
  const late = Promise.withResolvers<typeof warm>();
  const earlier = client.fetchQuery({ queryKey: positions, queryFn: (ctx) => positionRead(ctx, late.promise) });
  await expect(
    client.fetchQuery({
      queryKey: summary('base'),
      queryFn: (ctx) => positionRead(ctx, Promise.reject(refused)),
    }),
  ).rejects.toBe(refused);
  late.resolve(warm);
  await expect(earlier).rejects.toThrow();
  expect(listener.getCurrentResult()).toMatchObject({ data: undefined, error: refused });
  expect(client.getQueryData(summary('base'))).toBeUndefined();
  expect(client.getQueryData(summary('all'))).toBeUndefined();
  for (const key of kept) expect(client.getQueryData(key)).toBe('unchanged');
  stop();
});

it('keeps the same keys on retry and accepts a repaired earlier observation', async () => {
  const client = new QueryClient();
  client.setQueryData(positions, warm);
  client.setQueryData(summary('all'), { value: '90' });
  const read = (reply: Promise<typeof warm>) =>
    client.fetchQuery({
      queryKey: positions,
      queryFn: (ctx) => positionRead(ctx, reply),
      structuralSharing: newestFirst,
    });
  await expect(read(Promise.reject(refused))).rejects.toBe(refused);
  expect(client.getQueryData(positions)).toBeUndefined();
  expect(client.getQueryData(summary('all'))).toBeUndefined();
  const repaired = { positions: ['one'], asOf: 99 };
  await read(Promise.resolve(repaired));
  expect(client.getQueryData(positions)).toEqual(repaired);
});

it('takes the list a pending position joined, whatever its time, and otherwise only a newer one', () => {
  const waiting = { positions: [], pending: 1, asOf: 100 };
  const joined = { positions: ['one'], pending: 0, asOf: 99 };
  expect(newestPositions(waiting, joined)).toBe(joined);
  expect(newestPositions(joined, { ...joined, asOf: 98 })).toBe(joined);
});

it('drops a disputed row even when another replaces it with an older valuation and the count stays the same', () => {
  const before = { positions: [{ id: 'one' }], pending: 1, asOf: 100 };
  const next = { positions: [{ id: 'two' }], pending: 1, asOf: 90 };
  expect(newestPositions(before, next)).toBe(next);
});
