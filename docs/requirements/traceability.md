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
| G-07 | ADR-0142, ADR-0143, ADR-0079 | Legal reading of the performance fee, cashback, points and the public ranking, the privacy review, and whether automation (ADR-0167) makes INVICTUS a custodian; until then they stay off | 1.0 |
| G-08 | ADR-0107 third-party terms | Answers from the providers it names; a provider without one is not used. Privy's terms and acceptable use policy were read on 2026-10-19 (ADR-0165 to ADR-0168) | 1.0 |
| G-10 | Chain questions parked on `stash/unresolved-decisions` | Measured one by one; each has a fail-closed rule in force. The Solana replay question is closed by ADR-0163 | before the action they gate |

## Resolved during the review

| Finding | Resolution |
| --- | --- |
| Revenue, rewards, claims, cost basis, wallet import, access, Telegram deliveries and media had no ADR | ADR-0142 to ADR-0150 |
| No requirements, plans, independent review, release scheme, delivery metrics, triage or lessons | ADR-0151 to ADR-0157, this folder, the pull request template and `SECURITY.md` |
| A user-facing MEV toggle could send an exposed operation publicly | No toggle; ADR-0116 sends privately wherever possible, and the review says how it is sent (FR-040) |
| Pool analytics and range estimates looked descoped | ADR-0097 now limits them to the series INVICTUS keeps (FR-026, FR-027) |
| A demo with simulated data would show invented values | Not built (FR-126, ADR-0024) |
| G-01 display currency | ADR-0164: CoinGecko's exchange rates, hourly |
| G-02 automation signer | ADR-0167: a Privy signer bound by the user's policy, off until G-07 |
| G-03 expected peak | 1,000 concurrent users and 200 requests a second, accepted by the owner (NFR-006) |
| G-04 supported browsers | The proposed list, accepted by the owner (NFR-052) |
| G-05 treasury custody | ADR-0145 accepted |
| G-06 media retention | ADR-0163 replaces uploaded media with replays drawn in the browser; nothing is stored |
| G-09 Privy facts | Read in Privy's documentation: access tokens last an hour, refresh tokens 30 days by default and configurable, multi-factor by passkey, authenticator app or SMS with a 15-minute default window, import takes the key in the app's page (ADR-0165, ADR-0166). Still checked in a sandbox: whether the refresh lifetime slides, the shortest window, import per family |
| G-11 lost queue | ADR-0169: rebuilt from Postgres |
| G-12 `wallets` wording | ADR-0170 restated ADR-0005; ADR-0174 holds the layout now |
| Privy's acceptable use policy | ADR-0168: sanctioned places blocked, sanctioned addresses refused |
