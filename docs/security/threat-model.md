# Threat model

STRIDE per trust boundary (ADR-0032), reviewed with every change that touches a boundary (ADR-0152). Each threat
names the decision that answers it; **Residual** is what remains and who carries it.

## Internet → Cloudflare → origin

| | Threat | Answer |
| --- | --- | --- |
| S | A request bypasses Cloudflare to the origin | Port 443 accepts Cloudflare's ranges only; authenticated origin pulls (ADR-0033, ADR-0040) |
| T | A response is altered in transit | TLS everywhere, HSTS preload (ADR-0034, ADR-0041) |
| D | Request floods and scraping | WAF, rate limits, Turnstile on sign-in, per-user and per-IP limits (ADR-0033, ADR-0072) |
| I | Server or version details leak | Minimal headers, honest status codes without internals (ADR-0034, ADR-0046) |

Residual: a Cloudflare outage takes the product down; accepted at one-server scale.

## Browser → api

| | Threat | Answer |
| --- | --- | --- |
| S | A stolen or forged session acts as a user | Privy JWT verified on every request, HttpOnly cookies, seven idle days (ADR-0029) |
| S | A stolen session moves funds or exports a key | Step-up: a one-time challenge signed by an embedded wallet enrolled in multi-factor (ADR-0165) |
| I | A private key typed for import is read by a script | Isolated import page: own and Privy's scripts only, no analytics or error reporting, key cleared after use (ADR-0166) |
| S | A sanctioned person or place uses INVICTUS | Edge blocking by country and region, declaration in the terms, screening of addresses against OFAC's list (ADR-0168) |
| T | A request changes fields it should not | Strict schemas, no mass assignment (ADR-0035) |
| T | Cross-site requests or framing | CORS and Origin checks, SameSite cookies, CSP with nonces and Trusted Types (ADR-0034) |
| R | A user denies an action | Operation records, confirmations bound to their simulated bounds, audit log (ADR-0081, ADR-0111) |
| I | One user reads another's data | Authorization on the server and row-level security (ADR-0037) |
| I | Third-party text runs as markup | Untrusted text is never rendered as HTML; names are normalized and lookalikes flagged (ADR-0035) |
| D | Expensive requests exhaust the api | Limits per user, keyset pagination, load shedding (ADR-0055, ADR-0060, ADR-0072) |
| E | A user reaches maintainer actions | The api has none: they live in the admin app, on the tailnet only, behind a tailnet identity, a passkey per action and the audit log (ADR-0173) |

## Transactions and signing

| | Threat | Answer |
| --- | --- | --- |
| T | A transaction does something other than what the user saw | Decoded, validated and simulated from fresh state; exact approvals; recipients checked (ADR-0112) |
| T | A malicious token or hook traps funds | Buy-and-sell simulation; honeypots and suspect tokens blocked; before-swap hooks fail closed (ADR-0110) |
| T | Front-running of exposed operations | Private submission where the chain has a path (ADR-0116) |
| E | A compromised server signs for users | No authorization key on users' wallets; every signature follows the user's confirmation (ADR-0111) |
| E | A compromised automation signer drains wallets | Only for users who opted in, within each user's policy: their own protocols' contracts, their own wallets as recipients, caps; removable by the user; a global kill switch (ADR-0167) |
| E | A fee step pays an attacker | Validation accepts only the configured fee address, for the exact reviewed amount (ADR-0142, ADR-0145) |
| R | A retry sends twice | Idempotent operations; signed bytes stored before broadcast (ADR-0117) |

Residual: a compromised page script can still ask for a signature the user confirms (ADR-0133); review popups stay on
by default.

## Server → RPC providers and third parties

| | Threat | Answer |
| --- | --- | --- |
| S | A provider answers with another block's state | Reads pinned by hash or number and proven by the block's timestamp (ADR-0088) |
| T | A provider omits or invents logs | Safe-range re-reads, reorg checks by hash, cross-operator halt detection (ADR-0089, ADR-0095) |
| T | A lookalike pool or token poses as a real one | Factory verification, trust tiers, issuance (ADR-0101, ADR-0106) |
| I | Keys leak in errors | Errors never contain URLs or keys (ADR-0087) |
| S | A user URL reaches internal addresses (SSRF) | The guarded fetch; user endpoints only broadcast (ADR-0036, ADR-0086) |
| D | A provider fails or rate-limits | Tiers, breakers, bulkheads, last good value with its state (ADR-0058, ADR-0086) |

## Inside the server

| | Threat | Answer |
| --- | --- | --- |
| E | A compromised container takes the host | Non-root, read-only, no capabilities, internal networks only (ADR-0040) |
| I | A copied backup or bucket reveals data | Encrypted backups with keys held elsewhere; sensitive fields encrypted (ADR-0041, ADR-0073) |
| T | A dependency or image is poisoned | Pinned lockfile and actions, release age, Trivy, SBOM and provenance (ADR-0012, ADR-0015) |
| I | A secret is committed or kept forever | gitleaks; 90-day rotation with an inventory (ADR-0021, ADR-0038) |
| R | An administrative change is denied | Append-only, hash-chained audit log (ADR-0081) |

## Maintainers

| | Threat | Answer |
| --- | --- | --- |
| S | A maintainer account is taken over | Multi-factor before the role is active; step-up per action (ADR-0165) |
| E | Direct access to the server | Tailscale and keys only, no public SSH, no root login (ADR-0040) |
| T | One person moves treasury funds | 2-of-3 multisigs (ADR-0145); claims proven on chain (ADR-0144) |

## Telegram

| | Threat | Answer |
| --- | --- | --- |
| S | The bot acts for the wrong user | Service credential plus the linked Telegram identity, checked by the api (ADR-0149) |
| E | A bot compromise reaches data or keys | The bot holds no keys and no database or queue access (ADR-0149) |
