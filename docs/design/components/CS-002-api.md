# CS-002: api

- Path: `apps/api`
- Status: Planned, no code yet
- Satisfies: FR-001, FR-002, FR-003, FR-004, FR-005, FR-006, FR-010, FR-011, FR-020, FR-021, FR-022, FR-023, FR-024,
  FR-025, FR-026, FR-027, FR-028, FR-030, FR-040, FR-041, FR-042, FR-043, FR-044, FR-045, FR-046, FR-047, FR-048,
  FR-049, FR-050, FR-051, FR-052, FR-053, FR-054, FR-055, FR-060, FR-061, FR-062, FR-063, FR-064, FR-065, FR-066,
  FR-067, FR-068, FR-069, FR-070, FR-071, FR-072, FR-073, FR-080, FR-082, FR-083, FR-084, FR-085, FR-086, FR-087,
  FR-088, FR-089, FR-090, FR-091, FR-092, FR-093, FR-094, FR-095, FR-097, FR-100, FR-101, FR-102, FR-103, FR-104,
  FR-105, FR-106, FR-111, FR-112, FR-113, FR-116, FR-117, FR-118, FR-121, FR-122, FR-123, FR-128; NFR-001, NFR-004,
  NFR-006, NFR-007, NFR-008, NFR-010, NFR-013, NFR-014, NFR-024, NFR-030, NFR-031, NFR-032, NFR-033, NFR-040, NFR-041
- Constrained by: ADR-0029, ADR-0034, ADR-0035, ADR-0037, ADR-0044, ADR-0046, ADR-0055, ADR-0060, ADR-0072, ADR-0081,
  ADR-0083, ADR-0111, ADR-0112, ADR-0117, ADR-0158, ADR-0159, ADR-0165, ADR-0167, ADR-0168, ADR-0173, ADR-0176,
  ADR-0177, ADR-0180, ADR-0183

## Responsibility

The only door into INVICTUS for the web app and the telegram app: procedures, the live WebSocket, sessions,
authorization and operations. It has no maintainer procedure; those are in `admin` (ADR-0173).

## Interface

- The 53 routes of ADR-0183, listed with their parameters in [api.md](../api.md), plus the telegram app's two delivery
  routes; oRPC procedures implementing the contract in `contracts`; OpenAPI, shown with Swagger UI locally and by
  `admin` in production.
- One WebSocket per tab: subscribe to topics, receive a snapshot with its revision, then deltas.
- Operations in two calls: `POST /v1/operations` builds, decodes, validates and simulates and answers the review;
  `/confirm` stores the signed bytes, fans them out and follows status.
- A search answers from stored figures at once and queues for refresh the results older than their pool's bound
  (ADR-0180).

## Depends on

`contracts`, `core`, `config`, `observability`, `db`, `data`, `chains`, `protocols`, `providers`, `transactions`,
`wallets`; cache Redis, queue Redis, Postgres.

## Invariants

- A request that needs a session is authenticated and authorized on the server, then again by row-level security; public
  reads need none.
- Hot data from its memory, warm from Redis; Postgres serves cooling and cold reads (ADR-0159).
- Load is bounded per user, IP and connection; it sheds load and drains on shutdown.
- A screen opens with at most three calls (NFR-008).
