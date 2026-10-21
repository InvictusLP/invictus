# DI-002: RPC providers

- Status: Planned, no code yet
- Satisfies: FR-094, FR-120, FR-122; NFR-005, NFR-011, NFR-013, NFR-071
- Constrained by: ADR-0084, ADR-0087, ADR-0088, ADR-0089, ADR-0090, ADR-0179, ADR-0182

## Purpose

Chain data and transaction broadcast.

## Interface used

JSON-RPC (and Solana streams) on four tiers (ADR-0182): dRPC (EVM) and Triton One (Solana, with its gRPC stream)
primary; Alchemy, and Helius then dRPC for Solana, secondary; free fallbacks; each chain's official endpoint. Helius
Sender sends Solana transactions; private paths per ADR-0179.

## Data exchanged

Calls carry contract and wallet addresses, never user identity.

## Risks and constraints

Rate limits, wrong or missing data, halts: tiers, breakers and block-pinned reads proven by timestamp. Costs are counted
against the cost model.

## Replacing it

Any endpoint whose capability probe passes; no provider-specific API is used for state.
