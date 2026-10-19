# Verification

How INVICTUS shows that it is built right (verification) and that it is the right thing (validation). This page maps
the levels of testing; the rules are ADR-0016 and ADR-0141 for the tools and coverage, and ADR-0162 for the release
gate. Each requirement says how it is verified in its own
row: [functional](../requirements/functional.md), [nonfunctional](../requirements/nonfunctional.md) and
[stories](../requirements/user-stories.md).

## Levels

| Level | Runs on | Proves | Where |
| --- | --- | --- | --- |
| Unit | Vitest, no network, injected fakes | Logic of one module | Every package |
| Property | fast-check | Math, units and codecs hold for every input; parsers survive arbitrary bytes | `core`, `protocols`, `contracts`, decoders |
| Integration | Vitest with Postgres, TimescaleDB and Redis from Compose, a database per run | Queries, migrations, outbox, queues, cache layers | `db`, `data`, apps |
| Fork | Mainnet forks in Compose (ADR-0066) | Transactions build, simulate and settle on real contracts | `transactions`, `protocols` |
| Contract | Vitest | The api's answers parse with the schemas in `contracts`; the mock runtime implements every procedure | api, web |
| Component | Vitest and Testing Library | Components and hooks | web |
| Browser | Playwright on the mock runtime, with axe, at phone and desktop widths | Main flows, accessibility, screenshots | web |
| Mutation | Stryker, on a schedule | The 100% modules' tests fail when their logic is wrong | `core`, `protocols`, `transactions`, `wallets`, api auth |
| Load and soak | Before launch (ADR-0077) | Twice the expected peak (NFR-006) | api, WebSockets, indexer |
| Smoke | After every deploy | A pool, a candle series and a session read through the public endpoints | Production |

Coverage floors and the modules held to 100% of branches are in ADR-0016.

## A change

1. A requirement's acceptance criteria become tests before or with the code; the test names the id it covers, e.g.
   `it('FR-050: a retry never sends twice', …)`.
2. A fixed bug gets a regression test that fails without the fix.
3. A flaky test is fixed or quarantined with an issue the same day.

## The release gate

ADR-0162 sets what a release candidate must show and how; [the release runbook](../runbooks/release.md) is where it is
applied.
