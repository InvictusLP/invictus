# Traceability

## Coverage

- Every functional requirement up to 1.0 names the ADRs that make it buildable, or is marked as configuration or a
  gap below; requirements after 1.0 may wait for their ADRs.
- Every ADR in force serves at least one requirement; ADR-0043 is superseded. Enabling decisions (tooling, stack,
  data, deployment) serve the constraints and qualities of [nonfunctional.md](nonfunctional.md).
- Every user story names the requirements it implements; tests name the story's criteria they prove.

These hold by `pnpm run check:traceability` in CI, not by review.

## Gaps

What the review found without a decision, and what resolves it. Each gap closes with an ADR or an owner input before
the milestone that needs it.

| Gap | Affects | Resolution | Needed by |
| --- | --- | --- | --- |
| G-01 | FR-093 display currency | An ADR for the exchange-rate source; proposed: CoinGecko's exchange rates, already a provider (ADR-0107), refreshed hourly and labelled with their time | 0.3 |
| G-02 | FR-054 automation | An ADR for a signer that acts on a rule, with limits and a kill switch; ADR-0111 forbids it until then | 1.1 |
| G-03 | NFR-006 expected peak load | Owner input; until then load tests use 1,000 concurrent users and 200 requests a second | before launch |
| G-04 | NFR-052 supported browsers | Owner confirms the proposed list | 0.2 |
| G-05 | ADR-0145 treasury custody | Owner accepts or changes the 2-of-3 multisigs | 1.0 |
| G-06 | ADR-0150 media retention | Owner accepts the 30-day deletion as an exception to ADR-0025, or video cards stay off | 0.5 |
| G-07 | ADR-0142, ADR-0143, ADR-0079 | Legal reading of the performance fee, cashback, points and the public ranking, and the privacy review; until then they stay off | 1.0 |
| G-08 | ADR-0107 third-party terms | Answers from the providers it names; a provider without one is not used | 1.0 |
| G-09 | ADR-0029, ADR-0030, ADR-0147 | Privy facts confirmed in a sandbox: session rotation, multi-factor options, import per family | 0.3 |
| G-10 | Chain questions parked on `stash/unresolved-decisions` | Measured or decided one by one; each has a fail-closed rule in force | before the action they gate |
| G-11 | ADR-0049, ADR-0073 queue after a lost server | An ADR for rebuilding queued jobs when the queue Redis is lost with the server; until then the restore runbook records the loss | before launch |
| G-12 | ADR-0005 wording against ADR-0111 | ADR-0005 calls `wallets` the "signing authority", ADR-0111 gives INVICTUS no authorization key; owner reconciles the wording by a superseding ADR. ADR-0111 holds meanwhile | 0.1 |

## Resolved during the review

| Finding | Resolution |
| --- | --- |
| Revenue, rewards, claims, cost basis, wallet import, access, Telegram deliveries and media had no ADR | ADR-0142 to ADR-0150 |
| No requirements, plans, independent review, release scheme, delivery metrics, triage or lessons | ADR-0151 to ADR-0157, this folder, the pull request template and `SECURITY.md` |
| A user-facing MEV toggle could send an exposed operation publicly | No toggle; ADR-0116 sends privately wherever possible, and the review says how it is sent (FR-040) |
| Pool analytics and range estimates looked descoped | ADR-0097 now limits them to the series INVICTUS keeps (FR-026, FR-027) |
| A demo with simulated data would show invented values | Not built (FR-126, ADR-0024) |
