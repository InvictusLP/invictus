# Data flow

The paths that carry most of INVICTUS's behavior, step by step. [ARCHITECTURE.md](../../ARCHITECTURE.md) is the
map; the rules are the ADRs each step names.

## A live update

A change on a chain reaches every browser tab that watches it, across processes (ADR-0158).

1. Entry: a tab opens one WebSocket to the api and subscribes to topics: a pool, its positions, alerts (ADR-0128).
2. Snapshot: the api reads the topic's latest state and revision from the cache Redis and sends it.
3. Change: the indexer or the worker commits the change to Postgres, then writes the topic's latest state with its new
   revision to the cache Redis and publishes the delta on the topic's channel.
4. Fan-out: every api process subscribed to the channel sends the delta to its clients, coalesced to at most ten a
   second per client; the latest state wins (NFR-004).
5. Healing: a revision gap means pub/sub lost a delta; the api reads the latest state again and sends a new snapshot.

<!-- diagram: live-update -->
```mermaid
%% A live update crossing processes, and how a lost delta heals. ADR-0158, ADR-0128.
sequenceDiagram
  participant I as indexer or worker
  participant P as Postgres
  participant R as Cache Redis
  participant A as api (each process)
  participant B as Browser tab
  B->>A: subscribe to a topic
  A->>R: read the topic's latest state and revision
  A-->>B: snapshot at revision n
  I->>P: commit events, candles, stats with the cursor
  I->>R: write the latest state at revision n+1
  I->>R: publish the delta on the topic's channel
  R-->>A: delta n+1
  A-->>B: delta n+1, coalesced to at most ten a second
  Note over R,A: a delta lost by pub/sub
  R-->>A: delta n+3, while n+2 is missing
  A->>R: read the latest state again
  A-->>B: new snapshot at revision n+3
```

## A read, by tier

Where a request is answered depends on the tier of the data (ADR-0159); how fresh the stored figures are is set by
the next section (ADR-0180).

1. Hot: the api's memory, kept current by the deltas above.
2. Warm: the cache Redis, written by its producer with its revision on every change. After a Redis restart a warm-up
   job refills it; until a key is back it is read through Postgres, and that read is counted.
3. Cooling: the cache Redis, filled from Postgres on a miss with the tier's TTL.
4. Cold: Postgres through the cache Redis with a long TTL; immutable public answers are also cached by Cloudflare
   (ADR-0046).
5. Concurrent misses for one key share one load; every entry carries its revision and a jittered TTL.

<!-- diagram: read-path -->
```mermaid
%% Where a read is answered, by its tier. ADR-0159, ADR-0046.
flowchart TD
  req([A read from the api]) --> tier{Tier of the data}
  tier -->|hot| mem[The api's memory: latest state, recent deltas, forming candles]
  tier -->|warm| warm[Cache Redis: written by its producer with its revision]
  tier -->|cooling| cool{In Cache Redis?}
  tier -->|cold| cold{In Cache Redis?}
  warm -->|key missing after a Redis restart| through[Read through Postgres, counted]
  cool -->|yes| hit1[Answer]
  cool -->|no, one load per key| pg1[(Postgres)] -->|set with the tier's TTL| hit1
  cold -->|yes| hit2[Answer]
  cold -->|no, one load per key| pg2[(Postgres)] -->|set with a long TTL| hit2
  hit2 -.->|immutable public answers| cdn[Cloudflare cache]
```

## A refresh, by activity

Chain figures change only when their pool has an event, so they are read again only then, within a bound set by the
pool's activity; attention decides what is pushed and when providers are asked (ADR-0180, NFR-016).

1. Dirty: every event the tail reads for a pool marks its chain figures dirty; a pool without events is never polled.
2. Class: the tail keeps each pool's rolling 15-minute swap rate. Busy (10 or more a minute) moves every block with the
   amounts its events carry and has its reserves read at least every 15 s; active (1 to 10) is read within 15 s; slow
   (under 1) within 120 s. Measured on 3,799 pools, these bounds keep the p95 drift under 0.5%
   (`invictus-research/2026-10-etl-e2e`).
3. Batch: dirty pools of one chain and one bound are read together, one Multicall per chain per interval.
4. Attention: hot pools are pushed every block that carries their events; market cap and supply refresh at 1 minute
   hot, 15 minutes warm, 6 hours cooling and daily cold; security daily warm, weekly cooling and before every trade.
5. Search: results answer at once with their time; those past their bound are queued once and pushed when refreshed.

<!-- diagram: refresh -->
```mermaid
%% Chain figures follow their pool's events within a bound set by its activity; attention sets push and third-party refresh. ADR-0180.
flowchart TD
  ev([An event of the pool in the tail: Swap, Mint, Burn, Sync]) --> dirty[The pool is marked dirty]
  dirty --> cls{Activity class from its rolling 15-minute swap rate}
  cls -->|busy: 10 or more a minute| busy[Moves every block with the amounts its events carry; reserves read at least every 15 s]
  cls -->|active: 1 to 10 a minute| active[Read again within 15 s]
  cls -->|slow: under 1 a minute| slow[Read again within 120 s]
  busy & active & slow --> mc[One Multicall per chain per interval for every dirty pool]
  mc --> store[(pool_state, pool_cards, pool_windows, cache Redis)]
  idle([No event since the last refresh]) --> none[Not read: nothing changed on chain]
  att{Attention} -->|hot: someone views it| push[Pushed every block that carries its events]
  att -->|hot, warm, cooling, cold| prov[Market cap 1 min, 15 min, 6 h, daily; security daily or weekly and before every trade]
  store --> push
```

<!-- diagram: search -->
```mermaid
%% A search answers from stored figures and refreshes the stale ones it returns. ADR-0180, ADR-0183, ADR-0101.
sequenceDiagram
  participant B as Browser
  participant A as api
  participant R as Cache Redis and search index
  participant W as worker
  participant C as Chains and providers
  B->>A: GET /v1/pools with q
  A->>R: look up the stored index
  A-->>B: results now, every figure with its time
  A->>W: queue results older than their bound, once per pool
  W->>C: one Multicall per chain, and providers past the warm interval
  W->>R: new figures with their revision
  R-->>A: deltas
  A-->>B: refreshed figures on the open results
  Note over B,A: opening a result makes its pool hot
  Note over A,C: an address INVICTUS has not seen is checked through its factory first
```

## A chain's tail

How the indexer follows one EVM chain without losing or doubling an event (ADR-0093 to ADR-0095, NFR-015).

1. Start: start, restart, reconnect, failover and the end of a halt are one event: the tail reads from its cursor to
   the read head, and the chain shows as catching up until it arrives.
2. Follow: a chain whose block time is at or above the latency budget (Ethereum, Base, HyperEVM) takes `newHeads`, then
   one `eth_getLogs` per block; the others (Robinhood, BSC, Arc), and any chain whose subscription dropped, are
   range-polled from the cursor once a second.
3. Reorg, block by block: a head whose parent hash does not match is re-read by number; if the header differs, events
   of the orphaned blocks are deleted, the new blocks fetched, and candles and stats recomputed from the fork's time.
4. Reorg, range-polled: every 30 s the logs of blocks that became `safe` are re-read; an event whose block now has
   another hash is deleted and what is missing is added.
5. Commit: events, candles and stats are written with the cursor in one transaction; the cursor advances by
   compare-and-swap.
6. Publish: the latest state goes to the cache Redis and its delta to pub/sub, as in the live update.
7. Halt: a chain whose head stops is halted, not failed over, and its clocks stop with it (ADR-0089).

Solana pools follow the same cursor rules over Triton's gRPC transaction stream, at `confirmed`, pruned against
`finalized`; without the stream, account notifications and gap reads take over (ADR-0182).

<!-- diagram: tail -->
```mermaid
%% One EVM chain's tail: cursor, gaps and reorgs. ADR-0093, ADR-0094, ADR-0095.
flowchart TD
  start([Start, restart, reconnect, failover or end of a halt]) --> catch[Read from the cursor to the read head; the chain shows catching up]
  catch --> mode{Block time against the latency budget}
  mode -->|at or above: Ethereum, Base, HyperEVM| heads[newHeads, then logs per block]
  mode -->|below: Robinhood, BSC, Arc; or newHeads dropped| poll[Range poll from the cursor once a second]
  heads --> parent{Parent hash matches?}
  parent -->|yes| write
  parent -->|no| reread{Header re-read by number differs?}
  reread -->|no| write
  reread -->|yes| reorg[Delete orphaned events, fetch the new blocks, recompute candles and stats from the fork]
  reorg --> write
  poll --> write[Write events, candles, stats; advance the cursor by compare-and-swap, one transaction]
  poll -->|every 30 s| safe[Re-read logs of blocks that became safe; delete an event whose block hash changed, add what is missing]
  safe --> write
  write --> publish[Write the latest state to Redis and publish deltas]
  publish --> mode
  mode -->|head stops| halt[Halted, not failed over; clocks stop]
  halt -->|head moves again| start
```

## An operation

From the user's request to finality (ADR-0111 to ADR-0117).

1. Entry: the browser asks for an operation with `POST /v1/operations`: its kind, inputs and an idempotency key
   (ADR-0183).
2. Reserve: the api creates the operation id and reserves it with its chain, address and nonce (ADR-0114, ADR-0117).
3. Build: it builds the transactions with that nonce, decodes, validates and simulates them from fresh state
   (ADR-0112), and returns the review: amounts, fees, gas, route, private or public.
4. Sign: the user confirms once; the wallet signs each transaction (ADR-0111), and the browser sends the bytes to
   `POST /v1/operations/{id}/confirm`. INVICTUS holds no key.
5. Store: the api stores the signed bytes and hash before the first broadcast (ADR-0117).
6. Send: the same bytes fan out to several endpoints, privately where the chain has a path, and on Robinhood to its
   sequencer (ADR-0179).
7. Status: the operation moves by the chain's own signals, never by a timer, and reaches the browser over the
   WebSocket (ADR-0113). Chains with no confirmed signal (Arc, HyperEVM) go from pending to finalized.

<!-- diagram: operation -->
```mermaid
%% An operation from request to finality. ADR-0111 to ADR-0117, ADR-0179, ADR-0183.
sequenceDiagram
  participant B as Browser
  participant A as api
  participant P as Privy wallet
  participant C as Chain
  B->>A: POST /v1/operations (kind, inputs, idempotency key)
  A->>A: create the operation id, reserve chain, address and nonce (ADR-0114, ADR-0117)
  A->>A: build, decode, validate, simulate from fresh state (ADR-0112)
  A-->>B: review: amounts, fees, gas, route, private or public
  B->>P: one confirmation, then sign each transaction (ADR-0111)
  P-->>B: signed bytes
  B->>A: POST /v1/operations/{id}/confirm with the signed bytes
  A->>A: store the bytes and hash before the first broadcast (ADR-0117)
  A->>C: fan out the same bytes, privately where possible (ADR-0179)
  A->>C: follow status by the chain's finality signals (ADR-0113)
  A-->>B: status over the WebSocket
```

<!-- diagram: operation-states -->
```mermaid
%% An operation's status, set only by its chain's signals, never by a timer. ADR-0113, ADR-0117.
stateDiagram-v2
  [*] --> submitted: signed bytes stored, then broadcast
  submitted --> pending: a provider finds the hash
  pending --> confirmed: the chain's confirmed signal
  pending --> finalized: receipt exists, on chains with no confirmed signal (Arc, HyperEVM)
  confirmed --> pending: its block is reorged
  confirmed --> finalized: the chain's finalized signal
  pending --> failed: receipt shows a revert
  pending --> dropped: not found on two providers, past the measured deadline, nonce not past ours
  finalized --> [*]
  failed --> [*]
  dropped --> [*]
  note right of dropped
    Until a chain's drop deadline is measured,
    its operations stay pending and their nonce is not reused.
  end note
```
