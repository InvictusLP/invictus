# CS-006: core

- Path: `packages/core`
- Status: Built: units, math, chains, addresses, pool identity, value states
- Satisfies: FR-021, FR-121; NFR-020, NFR-060
- Constrained by: ADR-0170, ADR-0016, ADR-0024, ADR-0045, ADR-0084

## Responsibility

The vocabulary every other part shares: bigint and fixed-point math, token units, CAIP-2 and pool identity, branded
types, and the value states.

## Interface

- Unit conversion between smallest units and decimal strings; fixed-point arithmetic without floats.
- Identity of chains (CAIP-2), EVM and Solana addresses, and pools; tokens are a chain and an address.
- The value type: exact, stale with its age, unavailable with its reason, or disputed.

## Depends on

Nothing in the workspace; `@scure/base` for base58.

## Invariants

- Amounts are `bigint`; a missing value is never zero.
- Its math and units have 100% branch coverage and property tests.
