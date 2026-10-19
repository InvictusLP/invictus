# Design

What the system is made of and how its parts behave, below the map in [ARCHITECTURE.md](../../ARCHITECTURE.md). The
decisions themselves are ADRs in [docs/decisions](../decisions/README.md); nothing here overrides one.

| Document | Holds |
| --- | --- |
| [data-flow.md](data-flow.md) | A live update, a read by tier, a chain's tail and an operation, step by step |
| [diagrams/](diagrams) | The Mermaid source of every diagram (ADR-0160) |

## Diagrams

| Source | Shows | Shown in |
| --- | --- | --- |
| [context](diagrams/context.mmd) | Users and the services INVICTUS depends on | ARCHITECTURE.md |
| [containers](diagrams/containers.mmd) | Processes and stores on the server | ARCHITECTURE.md |
| [packages](diagrams/packages.mmd) | Workspace layers and import rules | ARCHITECTURE.md |
| [data-flow](diagrams/data-flow.mmd) | Chain data from ingestion to the browser | ARCHITECTURE.md |
| [operation](diagrams/operation.mmd) | An operation from request to finality | ARCHITECTURE.md, data-flow.md |
| [trust-boundaries](diagrams/trust-boundaries.mmd) | Trust zones and the boundaries between them | ARCHITECTURE.md |
| [deployment](diagrams/deployment.mmd) | From an approved image to production | ARCHITECTURE.md |
| [live-update](diagrams/live-update.mmd) | A live update across processes, and its healing | data-flow.md |
| [read-path](diagrams/read-path.mmd) | Where a read is answered, by tier | data-flow.md |
| [tail](diagrams/tail.mmd) | One EVM chain's tail: cursor, gaps, reorgs | data-flow.md |
| [operation-states](diagrams/operation-states.mmd) | An operation's statuses | data-flow.md |
| [delivery](diagrams/delivery.mmd) | How a change reaches `main` | CONTRIBUTING.md |

To change a diagram, edit its `.mmd` file, run `pnpm run sync:diagrams`, then `pnpm run check:diagrams`.
