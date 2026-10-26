# Non-functional requirements

How well INVICTUS must do what [functional.md](functional.md) lists, grouped by the quality characteristics of
ISO/IEC 25010. Each has a measurable target, the ADR that sets it, and how it is verified. A target marked *owner input*
waits for a number only the owner can give; until then the stated default applies.

## Performance efficiency

| ID | Requirement | Source | Verified by |
| --- | --- | --- | --- |
| NFR-001 | Reads answer within 500 ms at the 99th percentile, measured at Cloudflare over 30 days | ADR-0075, ADR-0046, ADR-0047, ADR-0048, ADR-0053, ADR-0055, ADR-0057, ADR-0159 | SLO dashboard (ADR-0074) |
| NFR-002 | At the 75th percentile of real users: LCP ≤ 2.5 s, INP ≤ 200 ms, CLS ≤ 0.1 | ADR-0139 | PostHog web vitals; Playwright before release |
| NFR-003 | Each route's first-load JavaScript stays within its recorded budget, which only falls | ADR-0139 | CI bundle check |
| NFR-004 | A live update leaves the api within 500 ms of its ingestion, coalesced to at most ten deltas a second per topic and client | ADR-0158 | Load test; telemetry |
| NFR-005 | Upstream calls per block depend on the distinct state read, not on the number of viewers: one viewer and 1,000 viewers of a pool cost the same RPC calls | ADR-0087, ADR-0180 | Load test with call counts (ADR-0090) |
| NFR-006 | The api and WebSockets hold twice the expected peak with the latencies above, and a 24-hour soak shows no leak. Expected peak: 1,000 concurrent users and 200 requests a second, accepted by the owner on 2026-10-19 | ADR-0077 | k6 load and soak tests before launch |
| NFR-007 | Starting limits hold per user, IP and connection as configured (500 hot pools per chain, 120 public and 300 private requests a minute, 50 subscriptions per connection, export and alert caps) | ADR-0072 | Integration tests; telemetry |
| NFR-008 | A screen opens with at most three api calls; everything after it arrives over the live connection | ADR-0183 | Browser tests counting requests per screen |

## Reliability

| ID | Requirement | Source | Verified by |
| --- | --- | --- | --- |
| NFR-010 | The api and the web app answer successfully 99.5% of the time over 30 days | ADR-0075 | SLO burn-rate alerts |
| NFR-011 | Each chain's tail stays within its head-lag tolerance 99% of the time (k = 1 to 5 blocks, 3 Solana slots) | ADR-0075, ADR-0087 | Head-lag metric |
| NFR-012 | At most five minutes of user data is lost, and service returns within one hour | ADR-0073, ADR-0169 | Quarterly restore drill |
| NFR-013 | A provider, Redis or Postgres failure degrades the product as designed and it recovers on its own | ADR-0058, ADR-0060, ADR-0077, ADR-0049, ADR-0050, ADR-0059 | Failure drills before launch |
| NFR-014 | A deploy never interrupts the api or the web app, and a bad deploy returns to the previous digest | ADR-0071, ADR-0067 | Smoke tests after each deploy |
| NFR-015 | A reorg, halt, restart or provider gap never loses or doubles an event | ADR-0094, ADR-0095, ADR-0089, ADR-0088, ADR-0175, ADR-0184 | Fork and fault-injection tests |
| NFR-016 | A stored chain figure is never older than its pool's activity bound: the next block for a busy pool, 15 s for an active one, 120 s for a slow one; a pool without events is not read | ADR-0180 | Freshness metric per class; drift replay as in `2026-10-etl-e2e` |

## Functional correctness

| ID | Requirement | Source | Verified by |
| --- | --- | --- | --- |
| NFR-020 | Amounts are exact integers end to end; no value that could not be read is shown as zero | ADR-0024, ADR-0054, ADR-0056, ADR-0175 | Property tests; contract tests |
| NFR-021 | Local position values and fees equal the contracts' within their rounding; drift is caught within an hour | ADR-0102, ADR-0100 | Golden vectors; hourly production check |
| NFR-022 | A token's price is within the thresholds of its reference routes, or unavailable | ADR-0105 | Price tests against recorded routes |
| NFR-023 | Every fee charged equals the fee in the confirmed review, to the last unit | ADR-0142 | Tests per fee class and tier |
| NFR-024 | A retry can never send a second transaction for one user action | ADR-0117, ADR-0114 | Crash and timeout tests |

## Security

| ID | Requirement | Source | Verified by |
| --- | --- | --- | --- |
| NFR-030 | INVICTUS stores no user key and signs nothing without the user's confirmation | ADR-0026, ADR-0111, ADR-0133, ADR-0145 | Review of every signing path (ADR-0171) |
| NFR-031 | Every transaction is decoded, checked and simulated before confirmation; exact approvals only | ADR-0112 | Tests per operation kind |
| NFR-032 | Sessions are verified on every request and end after seven idle days; sensitive actions need a fresh step-up | ADR-0029, ADR-0165, ADR-0173 | Auth tests |
| NFR-033 | Public endpoints sit behind Cloudflare with WAF, rate limits and strict headers; the origin accepts only Cloudflare | ADR-0033, ADR-0034, ADR-0040, ADR-0035, ADR-0037, ADR-0039, ADR-0041, ADR-0081, ADR-0082 | External scan before launch |
| NFR-034 | No high or critical advisory ships; no disallowed license is installed | ADR-0013, ADR-0015 | CI audit, license check, Trivy |
| NFR-035 | Secrets are rotated at least every 90 days and never committed | ADR-0021, ADR-0038 | gitleaks; secrets inventory |
| NFR-036 | The threat model covers every trust boundary and is updated with each change that touches one | ADR-0032, ADR-0152 | Pull request review |

## Privacy and compliance

| ID | Requirement | Source | Verified by |
| --- | --- | --- | --- |
| NFR-040 | Personal data is limited to the inventory, each field with its purpose, legal basis and retention | ADR-0079, ADR-0025 | `docs/security/data-inventory.md` review |
| NFR-041 | A data request is answered within the shorter of the PDP law's and the GDPR's periods, never later than one month; erasure runs within 3×24 hours of verification | ADR-0079, ADR-0080 | Erasure job tests; request log |
| NFR-042 | A personal-data breach is notified within 3×24 hours to users and the Indonesian authority, and within 72 hours to the EU authority | ADR-0079, ADR-0076 | Incident drill |
| NFR-043 | Analytics run only after consent and hold no personal data | ADR-0052 | Consent tests |

## Usability and compatibility

| ID | Requirement | Source | Verified by |
| --- | --- | --- | --- |
| NFR-050 | Every screen meets WCAG 2.2 AA in both themes | ADR-0137 | axe in Playwright; manual keyboard pass |
| NFR-051 | Every screen works on phone, tablet and desktop widths, from 360 px | ADR-0138 | Playwright at three widths |
| NFR-052 | The last two versions of Chrome, Edge, Firefox and Safari, and current iOS Safari and Android Chrome, are supported, as accepted by the owner on 2026-10-19 | this document | Playwright on Chromium, Firefox and WebKit |
| NFR-053 | Every screen handles loading, signed-out, empty, failed and partial states without layout shift | ADR-0135 | Component and browser tests |
| NFR-054 | The interface is in English | ADR-0123 | Review |

## Maintainability and deployability

| ID | Requirement | Source | Verified by |
| --- | --- | --- | --- |
| NFR-060 | Coverage per package ≥ 90% lines and 85% branches, 100% branches in the critical modules; thresholds only rise | ADR-0016 | CI coverage |
| NFR-061 | Pull requests stay near 400 changed lines, with their plan, tier and evidence, checked by CI and their author with recorded evidence, complex ones approved by the owner | ADR-0018, ADR-0152, ADR-0171 | Pull request review |
| NFR-062 | Workspace import boundaries hold; no unused code or dependency is merged | ADR-0011, ADR-0018 | dependency-cruiser and knip in CI |
| NFR-063 | One image, deployed by digest, with migrations that allow a rollback | ADR-0067, ADR-0069, ADR-0062, ADR-0063, ADR-0064, ADR-0065, ADR-0066, ADR-0070, ADR-0154 | Deploy workflow |
| NFR-064 | Delivery is measured by deployment frequency, lead time, change failure rate and time to restore | ADR-0155 | Monthly DORA review |
| NFR-065 | A release passes only on a production build, executed tests and validated stories, each shown by its command and output | ADR-0162 | Release pull request or issue |

## Cost

| ID | Requirement | Source | Verified by |
| --- | --- | --- | --- |
| NFR-070 | Every upstream call is counted by chain, provider, method and path, and a cost regression alerts within a day | ADR-0090 | Daily cost job |
| NFR-071 | Live tails of the six EVM chains cost about $3–5 a day at measured cadences; a chain nobody uses costs nothing | ADR-0093, ADR-0180 | Cost dashboard |
| NFR-072 | Every paid service alerts at 50%, 80% and 100% of its monthly budget | ADR-0078 | Provider budget alerts |

## Constraints

| ID | Requirement | Source | Verified by |
| --- | --- | --- | --- |
| NFR-080 | The code is proprietary and built from the research in its own repository | ADR-0001, ADR-0002, ADR-0003 | Review |
| NFR-081 | Every change follows the repository's process: pinned toolchain, one linter and formatter, Markdown and link checks, supply-chain settings, Conventional Commits, hooks, CI on affected packages, squash merges, kept requirements and lessons | ADR-0004, ADR-0006, ADR-0007, ADR-0008, ADR-0009, ADR-0010, ADR-0012, ADR-0014, ADR-0017, ADR-0172, ADR-0020, ADR-0022, ADR-0023, ADR-0151, ADR-0157, ADR-0160, ADR-0161, ADR-0206 | CI and branch protection |
| NFR-082 | The system is built on the decided stack: TypeScript on Node 24 with Fastify and oRPC contracts, viem and `@solana/kit` with Codama, and a Next.js web app moved in from `invictus-web` with Tailwind, TanStack Query, forms on `contracts`, and browser signing only | ADR-0174, ADR-0042, ADR-0044, ADR-0045, ADR-0085, ADR-0120, ADR-0121, ADR-0124, ADR-0127, ADR-0130, ADR-0141 | Review; dependency-cruiser |
