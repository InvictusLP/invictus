# WP-34: Protocol breadth

- Milestone: 1.0
- Stage: extract, transform
- Tier: standard
- Components: [CS-004](../design/components/CS-004-indexer.md), [CS-011](../design/components/CS-011-protocols.md)
- Needs: [WP-15](WP-15-solana.md)
- Delivers: FR-124
- Constrained by: ADR-0099, ADR-0100, ADR-0102, ADR-0118

## Goal

Cover every deployment of ADR-0099: Pancake, Aerodrome, Ramses, Meteora DAMM v2 and Raydium, each proven exact.

## Scope

In:

- An adapter per variant with ABIs or IDLs, decoders and golden vectors.

Out:

- Nothing beyond what is listed under In.

## Read first

- ADR-0099, ADR-0100, ADR-0102.

## Steps

1. Fetch each variant's ABI or IDL from its verified source and commit it with its source, match and date (ADR-0100).
2. Write the adapter: deployments, decoders and quirks (staking, hooks, fee models) on the shared math of its family;
   Solana programs on ported math.
3. Decode real logs or instructions of every kind the adapter handles as golden vectors.
4. Prove positions exact against the contracts on at least one chain before the variant is served (ADR-0102).
5. Add deployments with addresses verified at an official source, then their registry scans and tails.
6. Keep every action disabled with its reason until its full cycle is recorded (ADR-0118).

## Pull requests

| # | Branch | Holds |
| --- | --- | --- |
| 1 | `feat/protocols-<variant>` | one pull request per variant |

## Tests

| Test | Level | Proves |
| --- | --- | --- |
| Golden vectors per variant | unit | NFR-021 |
| Every variant of ADR-0099 decodes its golden vectors | unit | FR-124 |

## Done when

- [ ] Every variant of ADR-0099 served.

## Risks and rollback

- Rollback: a variant is switched off.
