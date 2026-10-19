# Verification

How INVICTUS shows that it is built right (verification) and that it is the right thing (validation). The tools are
decided in ADR-0016 and ADR-0141; the release gate in ADR-0162. Each requirement says how it is verified in its own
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
| Load and soak | Before launch (ADR-0077) | Twice the expected peak within the latency objectives | api, WebSockets, indexer |
| Smoke | After every deploy | A pool, a candle series and a session read through the public endpoints | Production |

Coverage is a floor per package that only rises: 90% lines, statements and functions and 85% branches, 100% branches
in the critical modules ADR-0016 names.

## A change

1. A requirement's acceptance criteria become tests before or with the code; the test names the id it covers, e.g.
   `it('FR-050: a retry never sends twice', …)`.
2. A fixed bug gets a regression test that fails without the fix.
3. A flaky test is fixed or quarantined with an issue the same day.

## The release gate

A release candidate passes when all of these hold, each shown by the command, its exit code and the runner's own
summary lines (ADR-0162):

- The production build exits 0 and produces the image; a green unit run does not stand in for it.
- The test runner executed suites: zero suites or zero tests collected is a failure, not a pass.
- Coverage floors hold; lint, types, boundaries, knip, licenses, advisories and traceability are clean.
- Every user story in the milestone has its acceptance criteria shown passing, by a test or a recorded check
  (validation).
- A reviewer that did not write the change re-ran the tests once and got the same totals (ADR-0153).

A failure sends the change back to development with the blockers named. After three failed rounds, the owner decides
how to proceed.
