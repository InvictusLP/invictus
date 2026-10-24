# Requirements

What INVICTUS must do and how well, traced to the decisions that make it buildable (ADR-0151).

| Document | Holds |
| --- | --- |
| [functional.md](functional.md) | `FR-` requirements by area, each with its milestone and ADRs |
| [nonfunctional.md](nonfunctional.md) | `NFR-` requirements by ISO/IEC 25010 characteristic, with targets and verification |
| [user-stories.md](user-stories.md) | `US-` journeys with acceptance criteria that tests name |
| [traceability.md](traceability.md) | Coverage, gaps and how each is resolved |

`pnpm run check:traceability` fails CI when an ADR in force serves no requirement or a reference is broken; with
`--print` it lists the requirements each ADR serves.

## Ids and status

- Ids are stable and never reused. A removed requirement keeps its id with milestone `dropped`.
- A requirement is **proposed** until the owner signs off the scope of its milestone, then **approved**. A change of
  scope is a pull request that updates the requirement and its traceability together.

## Milestones

| Milestone | Scope |
| --- | --- |
| 0.1 | Pipeline proof: the first slice (ADR-0119), from a chain read to a signed transaction, end to end |
| 0.2 | Read-only terminal on all seven chains |
| 0.3 | My account: positions, results, portfolio, balances |
| 0.4 | Money: every wallet and liquidity action |
| 0.5 | Away from the terminal: alerts, Telegram, share cards |
| 1.0 | Public launch: rewards, fees, access gate, bridge, privacy rights, every protocol of ADR-0099 |
| 1.1–1.6 | After launch: automation, deeper analysis, tools for heavy users, agents, reach, protocol depth |

Nothing up to 1.0 depends on a requirement after it.

## Sign-off

| Milestone | Scope signed off by the owner |
| --- | --- |
| 0.1 | 2026-10-19, on the agent's recommendation |
| 0.2–1.0 | 2026-10-19, on the agent's recommendation |

Owner inputs that change a target are listed as gaps in [traceability.md](traceability.md).
