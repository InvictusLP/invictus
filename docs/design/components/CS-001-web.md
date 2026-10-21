# CS-001: web

- Path: `apps/web`
- Status: Planned, no code yet
- Satisfies: FR-001, FR-002, FR-003, FR-004, FR-005, FR-006, FR-008, FR-009, FR-010, FR-011, FR-020, FR-021, FR-022,
  FR-023, FR-024, FR-025, FR-026, FR-027, FR-028, FR-029, FR-030, FR-040, FR-041, FR-042, FR-043, FR-044, FR-045,
  FR-046, FR-048, FR-049, FR-053, FR-054, FR-060, FR-061, FR-062, FR-063, FR-064, FR-065, FR-066, FR-067, FR-068,
  FR-069, FR-070, FR-071, FR-072, FR-073, FR-080, FR-081, FR-082, FR-083, FR-084, FR-085, FR-086, FR-087, FR-088,
  FR-089, FR-090, FR-091, FR-092, FR-093, FR-095, FR-096, FR-100, FR-101, FR-102, FR-103, FR-104, FR-105, FR-113,
  FR-114, FR-117, FR-118, FR-121, FR-122, FR-123, FR-125, FR-127, FR-128; NFR-002, NFR-003, NFR-008, NFR-043, NFR-050,
  NFR-051, NFR-052, NFR-053, NFR-054
- Constrained by: ADR-0024, ADR-0034, ADR-0052, ADR-0120, ADR-0121, ADR-0122, ADR-0123, ADR-0124, ADR-0125, ADR-0126,
  ADR-0127, ADR-0128, ADR-0129, ADR-0130, ADR-0131, ADR-0132, ADR-0133, ADR-0134, ADR-0135, ADR-0136, ADR-0137,
  ADR-0138, ADR-0139, ADR-0140, ADR-0141, ADR-0163, ADR-0164, ADR-0166, ADR-0167, ADR-0176, ADR-0183

## Responsibility

The workstation in the browser: public pages rendered on the server, signed-in screens in the browser. Presents what the
api returns; holds no business logic, no RPC access and no transaction building.

## Interface

- Routes by feature: Discover, pool workstation, Positions, Portfolio, Rewards, wallet, settings, legal pages.
- Calls the api only through the oRPC client and TanStack Query; one live client per tab for topics.
- Moving in (ADR-0121) changes its draft calls to the routes of ADR-0183: search and facets fold into the pool list,
  quotes into `/v1/quotes`, server-sent events into the WebSocket, errors into RFC 9457.
- Signs through Privy and wagmi after the one confirmation in the operation tray.

## Depends on

`contracts`, `core`; Privy in the browser (DI-001).

## Invariants

- Every value is formatted in one place and shows its state; a missing value is never zero.
- Every screen handles loading, signed-out, empty, failed and partial states.
- Accessible (WCAG 2.2 AA), responsive from 360 px, within its bundle budget.
