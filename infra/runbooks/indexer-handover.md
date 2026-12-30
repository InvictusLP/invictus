# Return to the Rust indexer after TypeScript ran

Follow this whenever the TypeScript indexer has written to a chain that the Rust indexer had written before, and Rust is
about to write again. A rollback of the indexer image and the deploy after it are such a case. Do it for each chain
TypeScript ran on.

## Why

Both indexers write `market.swaps`. Only Rust keeps `market.swap_minutes`, the per-minute totals its pool figures are
summed from. TypeScript changes the swaps and leaves the minutes as they were.

Rust notices most of this from a pool's last swap. It cannot see these cases, and then reports counts and volumes as
`exact` although they are wrong, because the last times or the counts still agree:

| What TypeScript did | What stays wrong |
| --- | --- |
| Added a swap at the same instant as the last counted one | The count is too low until the pool's next swap |
| Replaced the last block by one with the same time and number of swaps | The volume; the next swap does not repair it |
| Rolled back the only swaps of a minute | The swaps that are gone still count; the next swap does not repair it |

Where the chain's head is followed, such a figure can stay `exact` for a day, and for two in the previous period.

## Steps

1. Stop the TypeScript indexer and check that no indexer runs for the chain. Keep the API out of traffic until step 5
   passes: the stored figures are shown as they are until the rebuild replaces them.
2. Find the chain's number: `SELECT chain_no,slug FROM network.chains;`
3. As the `indexer` role, before Rust starts, run the repair for that chain:

   ```sh
   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -c "SET handover.chain='<chain_no>'" -f infra/runbooks/indexer-handover-repair.sql
   ```

   It removes the minutes that lost all their swaps, then makes every pool of the chain owe a full rebuild:

   ```sql
   UPDATE market.pool_due SET rebuild_from_at='-infinity',window_at=now() WHERE chain_no=<chain_no>;
   ```

   The update alone is not enough. A rebuild replaces minutes that still have swaps and does not look for empty ones.
4. Start the Rust indexer. It rebuilds the newest 48 hours of each pool in pages.
5. Compare all six frames of every pool (`5m`, `15m`, `30m`, `1h`, `4h`, `1d`) with the raw swaps, as the same role:

   ```sh
   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -c "SET handover.chain='<chain_no>'" -f infra/runbooks/indexer-handover-check.sql
   ```

   It only reads. It recomputes swaps, buys, volume and fees of each frame and the one before it, and the price change.

   | Result | Do |
   | --- | --- |
   | Only `match`, `unavailable` and `expired` | Go on. `unavailable` frames state no count. See Limits for `expired` |
   | `pending` | Wait and run it again |
   | `differs` or `missing` | **Hold.** Do not serve. Repeat from step 1 once. If it stays, keep the API out of traffic and find the cause |
   | No rows | **Hold.** The chain number is wrong or the chain has no pools |

6. Pool cards copy the hour's volume and the day's APR. Wait until the worker has none left to refresh, then serve:

   ```sql
   SELECT count(*) FROM market.pool_due WHERE chain_no=<chain_no> AND card_at<=now();
   ```

## Limits

- Prices are kept three days. A rebuilt minute without its price has its swaps but no volume, and the frame says so. If
  a price expires between the rebuild and the check, the frame `differs` once: repeat from step 1.
- Raw swaps are kept 30 days. A frame that ends at a trade about that old can read further back than the swaps do. The
  check calls it `expired` when it cannot be confirmed. The API shows such a frame as `stale`, never as `exact`.
- The check does not cover TVL, APR or volatility.
- It values two days of swaps of every pool on the chain. Its time on production data has not been measured.
- `node apps/indexer/rust/tests/postgres.mjs` runs both scripts on a Postgres of its own, with the real TypeScript writer
  between two Rust runs, for each case in the table.
