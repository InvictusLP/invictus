# Design

What the system is made of and how its parts behave, below the map in [ARCHITECTURE.md](../../ARCHITECTURE.md). The
decisions themselves are ADRs in [docs/decisions](../decisions/README.md); nothing here overrides one.

| Document | Holds |
| --- | --- |
| [data-flow.md](data-flow.md) | A live update, a read by tier, a refresh by activity, a search, a chain's tail and an operation, step by step |
| [pipeline.md](pipeline.md) | A figure's path from a chain to a screen: stages, data paths and every figure's lineage |
| [api.md](api.md) | The api's routes with their parameters, the calls per screen and a comparison with published LP APIs (ADR-0183) |
| [fees.md](fees.md) | How ADR-0186's fees are taken on chain, checked, recorded and paid out as rewards |
| [data-model.md](data-model.md) | Schemas, tables, roles, row-level security, retention and erasure (ADR-0175) |
| [components/](components) | One spec per app and package: responsibility, interface, invariants (ADR-0161) |
| [interfaces/](interfaces) | One document per external service: what is used, data exchanged, risks (ADR-0161) |
| [traceability.md](traceability.md) | Requirements to components and interfaces, and each to its ADRs; generated |
| [diagrams/](diagrams) | The Mermaid source of every diagram (ADR-0160) |

## Components

| Spec | Component | Spec | Component |
| --- | --- | --- | --- |
| [CS-001](components/CS-001-web.md) | web | [CS-009](components/CS-009-contracts.md) | contracts |
| [CS-002](components/CS-002-api.md) | api | [CS-010](components/CS-010-chains.md) | chains |
| [CS-003](components/CS-003-worker.md) | worker | [CS-011](components/CS-011-protocols.md) | protocols |
| [CS-004](components/CS-004-indexer.md) | indexer | [CS-012](components/CS-012-db.md) | db |
| [CS-005](components/CS-005-telegram.md) | telegram | [CS-013](components/CS-013-data.md) | data |
| [CS-006](components/CS-006-core.md) | core | [CS-014](components/CS-014-providers.md) | providers |
| [CS-007](components/CS-007-config.md) | config | [CS-015](components/CS-015-transactions.md) | transactions |
| [CS-008](components/CS-008-observability.md) | observability | [CS-016](components/CS-016-wallets.md) | wallets |
| [CS-017](components/CS-017-admin.md) | admin | [CS-018](components/CS-018-ui.md) | ui |

## External services

| Interface | Service | Interface | Service |
| --- | --- | --- | --- |
| [DI-001](interfaces/DI-001-privy.md) | Privy | [DI-006](interfaces/DI-006-security.md) | Token security |
| [DI-002](interfaces/DI-002-rpc.md) | RPC providers | [DI-007](interfaces/DI-007-routing.md) | Routing and bridging |
| [DI-003](interfaces/DI-003-cloudflare.md) | Cloudflare | [DI-008](interfaces/DI-008-observability.md) | Telemetry and alerting |
| [DI-004](interfaces/DI-004-telegram-bot-api.md) | Telegram Bot API | [DI-009](interfaces/DI-009-analytics.md) | Product analytics |
| [DI-005](interfaces/DI-005-market-data.md) | Market data and token facts | [DI-010](interfaces/DI-010-hosting.md) | Hosting and backups |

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
| [refresh](diagrams/refresh.mmd) | Refresh by pool activity and user attention | data-flow.md |
| [search](diagrams/search.mmd) | A search answering at once and refreshing stale results | data-flow.md |
| [tail](diagrams/tail.mmd) | One EVM chain's tail: cursor, gaps, reorgs | data-flow.md |
| [operation-states](diagrams/operation-states.mmd) | An operation's statuses | data-flow.md |
| [erd-network](diagrams/erd-network.mmd) | Schema `network`: Chains, blocks, heads, cursors, reorgs, provider health | data-model.md |
| [erd-dex](diagrams/erd-dex.mmd) | Schema `dex`: Protocols, variants, deployments, contracts, hooks | data-model.md |
| [erd-asset](diagrams/erd-asset.mmd) | Schema `asset`: Tokens, groups, metadata, risks, lists, prices | data-model.md |
| [erd-market](diagrams/erd-market.mmd) | Schema `market`: Pairs, pools, state, positions, limit orders, swaps, candles | data-model.md |
| [erd-account](diagrams/erd-account.mmd) | Schema `account`: Principals, identities, wallets, grants, shapes, settings | data-model.md |
| [erd-portfolio](diagrams/erd-portfolio.mmd) | Schema `portfolio`: Balances, holdings, ledger, days | data-model.md |
| [erd-execution](diagrams/erd-execution.mmd) | Schema `execution`: Operations, steps, orders, automations, copy trading, fees | data-model.md |
| [erd-alert](diagrams/erd-alert.mmd) | Schema `alert`: Rules, notifications, deliveries | data-model.md |
| [erd-reward](diagrams/erd-reward.mmd) | Schema `reward`: Programs, entries, referrals, quests, claims, leaderboard | data-model.md |
| [erd-social](diagrams/erd-social.mmd) | Schema `social`: Traders, their wallets, stats and followers | data-model.md |
| [erd-compliance](diagrams/erd-compliance.mmd) | Schema `compliance`: Sanctions, screenings, suspensions | data-model.md |
| [erd-admin](diagrams/erd-admin.mmd) | Schema `admin`: Maintainers, passkeys, sessions | data-model.md |
| [erd-system](diagrams/erd-system.mmd) | Schema `system`: Outbox, idempotency keys, webhooks, contract checks, settings | data-model.md |
| [erd-audit](diagrams/erd-audit.mmd) | Schema `audit`: Hash-chained log, erasures | data-model.md |
| [pipeline](diagrams/pipeline.mmd) | The pipeline by stage: extract, transform, load, serve, render | pipeline.md |
| [delivery-plan](diagrams/delivery-plan.mmd) | The work packages of the first slice and their order | docs/plan/README.md |
| [delivery](diagrams/delivery.mmd) | How a change reaches `main` | CONTRIBUTING.md |

To change a diagram, edit its `.mmd` file, run `pnpm run sync:diagrams`, then `pnpm run check:diagrams`.
