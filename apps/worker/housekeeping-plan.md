# Worker housekeeping: contract for windows-tick, discover and warm-up

Draft for approval. Each section is the contract a loop is built to; the build is three stacked PRs after approval.

## windows-tick: the bucket source

- **Problem.** `market.pool_windows` holds computed figures, not buckets, and the indexer's timing wheel is in its
  memory, so the worker cannot expire a window from either.
- **Source.** The worker recomputes a window from the candles the indexer already stores: 1m candles
  (`candles_ltf`) for 5m, 15m, 30m and 1h; 1h candles (`candles_htf`) for 4h and 1d. Swap count is the sum of `trades`,
  volume the sum of `volume_usd`, price change from the first open and last close in the window.
- **When.** Per chain, every `tick_ms` (a minute), only while the indexer is behind: the chain's `indexer` lease row is
  unheld or the checkpoint is older than `lag_s`. Otherwise the indexer's wheel does it and the tick does nothing.
- **Which pools.** Pools whose window row `as_of` is older than the shortest window that would now drop a bucket,
  found by one indexed query per page of `batch` pools; the work is proportional to pools with stale rows.
- **Writes.** Only the window columns the candles determine (swaps, volume, fees where priced, price change); the
  rest keep their value. A figure the candles cannot give stays as stored, never zero.
- **Lease.** A `windows-tick` lease kind per chain (migration adds it to the check).
- **Decision needed.** `pool_windows` is the indexer's table today. Either the worker gets column grants on the
  figures above (proposed), or the tick asks the indexer to recompute (needs a channel that does not exist).

## discover: the warm page format

- **Key.** `{env}:discover:{chain}:{tab}:{sort}`, one string holding JSON
  `{ "stamp": <unix s>, "poolIds": ["<id>", ...] }`: at most `k` ids (setting, default 100) in the sort's order.
  `tab` and `sort` are the contract's `poolListQuery` values; a USD sort is used only for sorts the contract lists.
- **Pass.** Every 15 s per chain, one pass over the chain's warm pools (attention levels hot and warm), keeping the top
  `k` per (tab, sort) in a bounded heap: O(n log k) time, O(k) memory per list. Missing figures sort last.
- **Write.** `SET` with a TTL of 4 passes; a pass that fails leaves the previous key until it expires.
- **Reader.** The api reads the key for the first page of an unfiltered list and falls back to its keyset query when
  the key is absent or older than its freshness bound; cards come from the existing card read, not from this key.
- **Attention.** The ids on the key stay warm (the api's heartbeat), which is how first pages stay fresh.

## warm-up: the lost-key marker

- **Marker.** `{env}:warm:epoch` in the cache Redis holds a UUID; the worker compares it with `system.queue_epoch`'s
  sibling row `system.cache_epoch`. A missing or different marker means the cache lost its keys.
- **Refill.** In pages of `batch` pools, in the order warm then cooling, from Postgres: pool state keys, latest candles,
  token prices, attention-independent watermark; each write carries its stored revision, so a newer live write wins.
  The marker is written last, after the final page, so an interrupted refill starts over.
- **Meanwhile.** The api reads through to Postgres on a miss; the indexer's own writes continue and win by revision.
- **Done when.** After a flushed cache every warm key is back within one pass.
- **Decision needed.** `system.cache_epoch` is a new one-row table (worker writes, all roles read); the alternative is
  keeping the marker only in Redis, which cannot tell a flush from a first start.

## Plan

1. warm-up (smallest, unblocks the api's read-through).
2. discover (needs the card read the api already has).
3. windows-tick (needs the grant decision).

Each PR is near 400 lines with its tests (a window expires on time with no event; discover pages equal a full sort's
first k; after a flushed Redis every warm key returns within one pass) and `Part of #119`.
