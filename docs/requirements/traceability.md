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
| G-07 | ADR-0142, ADR-0143, ADR-0079 | Legal reading of cashback, referral credit, points and the public ranking, the privacy review, and whether automation (ADR-0167) makes INVICTUS a custodian; until then they stay off | 1.0 |
| G-08 | ADR-0107 third-party terms | Answers from the providers it names; a provider without one is not used. Privy's terms and acceptable use policy were read on 2026-10-19 (ADR-0165 to ADR-0168) On 2026-10-21 Relay, KyberSwap, Meteora and Raydium terms still did not load for an automated reader; the questions to send are in `invictus-research/2026-10-third-party-terms`, plus GoPlus's compute units per Token Security call. | 1.0 |
| G-10 | Chain questions parked on `stash/unresolved-decisions` | Measured one by one; each has a fail-closed rule in force. The Solana replay question is closed by ADR-0163 On 2026-10-21 with funded test wallets: same-nonce replacement on Robinhood and each chain's drop deadline can now be measured (awaiting the owner's go for a few cents of fees); Multicall3 billing waits for dRPC's invoice, price thresholds for production data. | before the action they gate |
| G-13 | ADR-0181, FR-002 | Weights, caps and thresholds of the organic and trending scores calibrated on recorded tail data and a labelled set of wash-traded and organic pools, then approved by the owner; until then Trending is not built | 0.2 |
| G-14 | ADR-0107, ADR-0177 | The paid market-data plan, chosen from measured call volume (model: about 372,000 CoinGecko credits a month, which fits Analyst), and GoPlus's compute units per call; until then provider figures are unavailable Measured need fits CoinGecko Analyst ($129 a month, 500,000 credits; Basic at $35 is too small); GoPlus publishes plans (Free 150,000 CU, Test $199 for 6M) but not the units of a call, asked under G-08. | 1.0 |
| G-15 | ADR-0182 | Triton One probed like every endpoint (latency, the shared gRPC stream, transaction version 1, archive answers against Helius) and a failover drill to Helius; Helius moves to Developer if the degraded mode is too slow Still no Triton token on 2026-10-21; the stream-less fallback was measured instead (Helius, then Alchemy's streaming host, slot to screen 243 ms p50). | before Solana opens (0.2) |
| G-16 | ADR-0183, NFR-065 | `invictus-research/2026-10-etl-e2e` read back per route as the `api` role: every field of every route classed ok, stale, unavailable or missing; the 20 October run covered extraction and the provider comparison only On 2026-10-21 every read tier was timed end to end on seven chains (hot, warm, cold about 1 ms); the per-route field classification as the `api` role still needs a loader into the draft schema. | 0.1 |
| G-17 | ADR-0186, FR-052, FR-111 | Accepted by the owner on 2026-10-22; before launch: each provider's cut of our integrator fee confirmed (KyberSwap, Jupiter), LI.FI's fee wallet and Jupiter's referral accounts set, the cross-chain swap and bridge rates set, the starting values reset from a week of real usage | 1.0 |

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
| Refresh by read temperature alone polled pools that had not changed | ADR-0180: chain figures follow their pool's events within a bound set by its activity, measured on 3,799 pools (NFR-016) |
| 67 routes mapped from the screens and requirements | ADR-0183: 53 routes on the pattern of Meteora, Krystal and LP Agent; three calls at most per screen (NFR-008) |
| Solana's primary cost $49 a month | ADR-0182: Triton One first on a $125 deposit for 12 months, Helius second |
| Privy's acceptable use policy | ADR-0168: sanctioned places blocked, sanctioned addresses refused |
