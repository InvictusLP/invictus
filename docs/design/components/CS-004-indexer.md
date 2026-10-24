# CS-004: indexer

- Path: `apps/indexer`
- Status: Planned, no code yet
- Satisfies: FR-007, FR-022, FR-023, FR-024, FR-025, FR-026, FR-060, FR-061, FR-120, FR-122; NFR-004, NFR-005, NFR-011,
  NFR-015, NFR-016, NFR-071
- Constrained by: ADR-0089, ADR-0091, ADR-0093, ADR-0094, ADR-0095, ADR-0097, ADR-0101, ADR-0102, ADR-0158, ADR-0178,
  ADR-0180, ADR-0182

## Responsibility

Follows each chain's head for the pools in scope: one tail per chain, its cursor, gaps, reorgs, candles and stats at
ingest.

## Interface

- One tail per EVM chain (`newHeads` or a range poll) and per followed Solana pool (a transaction stream).
- Writes events, candles (valued in USD per swap, ADR-0178) and stats with its cursor in one transaction, then
  publishes the latest state and delta.
- Marks each pool with an event dirty and keeps its rolling 15-minute swap rate, which sets its activity class
  (ADR-0180).
- Solana pools are followed on Triton's gRPC stream, falling back to account notifications and gap reads (ADR-0182).

## Depends on

`core`, `config`, `observability`, `db`, `data`, `chains`, `protocols`; cache Redis.

## Invariants

- The cursor advances only by compare-and-swap after its rows are written.
- Above the safe head, data is provisional and rolled back on a reorg.
- A chain whose head stops is halted, not failed over.
