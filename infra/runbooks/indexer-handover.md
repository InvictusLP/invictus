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

   It removes the minutes that lost all their swaps, then makes every pool of the chain owe a full rebuild. Do not do only
   the second part by hand: a rebuild replaces minutes that still have swaps and does not look for empty ones.

   It must exit 0 and name the pools that owe a rebuild. A chain without pools is an error. On any error nothing was
   changed: fix the cause and run it again before going on. It allows itself 30 minutes, see Duration.
4. Start the Rust indexer. It rebuilds the newest 48 hours of each pool in pages.
5. Compare all six frames of every pool (`5m`, `15m`, `30m`, `1h`, `4h`, `1d`) with the raw swaps, as the same role:

   ```sh
   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -c "SET handover.chain='<chain_no>'" -f infra/runbooks/indexer-handover-check.sql
   ```

   It only reads. It recomputes swaps, buys, volume and fees of each frame and the one before it, and the price change.

   | Result | Do |
   | --- | --- |
   | Only `match`, `unavailable` and `expired` | Go on. `unavailable` frames state no count. See Limits for `expired` |
   | `pending` | Wait and run it again. The same pools still pending long after the rebuild: treat as `differs` |
   | `differs` or `missing` | **Hold.** Do not serve. Repeat from step 1 once. If it stays, keep the API out of traffic and find the cause |
   | An error | **Hold.** A chain without pools is an error: check its number |
   | No results | The chain's pools have no swaps and no frames. There is nothing to compare |

   A frame that matches counts as `match` even while its pool waits for a refresh, so new prices do not hold this up.
   Keep the `checked_at` that the last check printed.
6. Pool cards copy the hour's volume, the TVL and the day's APR. Run this until `waiting` is 0, then serve:

   ```sh
   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -c "SET handover.chain='<chain_no>'" -c "SET handover.checked_at='<checked_at>'" -f infra/runbooks/indexer-handover-cards.sql
   ```

   It counts only cards that may be older than the check. Cards that come due later are normal work.

## Duration

Measured on one development machine with synthetic swaps over 29 days, the older days compressed, logged in as `indexer`:

| Pools | Swaps | Repair | Check |
| --- | --- | --- | --- |
| 200 | 0.5 million | 30 s | 0.4 s |
| 2,000 | 3.0 million | 1 min 57 s | 1.6 s |
| 6,000 | 8.6 million | 5 min 10 s | 4.6 s |

It grows about in line with the number of stored swaps. Production will differ: time the check before the handover. The
repair took about 70 times as long here. If it reaches its limit of 30 minutes, nothing was changed: raise the limit at
the top of the script. The rebuild in step 4 comes on top and was not measured.

## Limits

- **The repair can lose volume for good on a chain whose head is not followed, such as Solana.** Prices are kept three
  days. The rebuild covers every pool of the chain, also those TypeScript never touched, and values the 48 hours before
  each pool's last trade again. Where the head is not followed, a quiet pool's frames still show those hours. Once their
  prices are gone, the volume and fees become unavailable and cannot be restored. Counts stay right. In a test, a pool
  quiet for 30 hours lost part of the previous day's volume and one quiet for 80 hours lost nearly all of it. Do not use
  this runbook on Solana until that is solved.
- A price that expires between the rebuild and the check makes a frame `differs` once: repeat from step 1.
- Raw swaps are kept 30 days. A frame that ends at a trade about that old can read further back than the swaps do: up
  to 48 hours, for the price it opened at. The check calls it `expired` when it cannot be confirmed. Such a frame is at
  least 28 days old, so the API shows it as `stale`, never as `exact`. A frame that reaches back before a young
  database's first swap is not `expired`.
- The check does not cover TVL, APR or volatility.
- `node apps/indexer/rust/tests/postgres.mjs` runs these commands, logged in as `indexer`, on a Postgres of its own with
  the real TypeScript writer between two Rust runs, for each case in the table.
