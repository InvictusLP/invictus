import { handler } from '../../http/bind.ts';
import { offsetOf } from '../../reads/offset.ts';
import { chainNoOf, periodOf } from '../../reads/portfolio.ts';
import { resultRows } from '../../reads/portfolio-rows.ts';

/** Closed results per page, the contract's bound on a page of rows. */
export const ROWS_PER_PAGE = 25;
export const PERIOD_DAYS = { '7d': 7, '14d': 14, '30d': 30 } as const;

/** A further page of the period's closed results, grouped as asked (by position without a group). */
export const listPortfolioHistory = handler('listPortfolioHistory', async ({ settings, clock }, { query }, call) => {
  const now = Math.floor(clock.now() / 1000);
  const offset = offsetOf(query.cursor);
  const { from, to } = periodOf(PERIOD_DAYS[query.period ?? '30d'], now);
  const { staleAfterSeconds } = settings()['api.market'];
  const { rows, more } = await call.db(call.principal(), async (client) =>
    resultRows(client, {
      chainNo: await chainNoOf(client, query.chain),
      from,
      to,
      group: query.group ?? 'position',
      limit: ROWS_PER_PAGE,
      offset,
      fresh: { now, staleAfter: staleAfterSeconds },
    }),
  );
  return { rows, nextCursor: more ? String(offset + ROWS_PER_PAGE) : null, asOf: now };
});
