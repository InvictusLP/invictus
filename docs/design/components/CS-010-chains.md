# CS-010: chains

- Path: `packages/chains`
- Status: Planned, no code yet
- Satisfies: FR-094, FR-120, FR-122; NFR-005, NFR-011, NFR-013, NFR-071
- Constrained by: ADR-0084, ADR-0085, ADR-0087, ADR-0088, ADR-0089, ADR-0090, ADR-0179, ADR-0182

## Responsibility

The RPC transport: plans, coalesces into Multicall, routes across provider tiers, breaks circuits, pins reads to a
block, and knows each chain's capabilities and finality.

## Interface

- One transport per chain with three channels: ingestion, trusted reads, broadcast.
- Tiers per ADR-0182: dRPC then Alchemy on EVM; Triton One then Helius and dRPC on Solana; free and official endpoints
  below. Broadcast fans out the same bytes, privately where the chain has a path (ADR-0179).
- Capability probes per endpoint; block-pinned reads proven by their timestamp.

## Depends on

`core`, `config`, `observability`; RPC providers (DI-002); viem and @solana/kit.

## Invariants

- An endpoint serves only the method classes its probe passed.
- A user-supplied endpoint only broadcasts that user's transactions, through the guarded fetch.
