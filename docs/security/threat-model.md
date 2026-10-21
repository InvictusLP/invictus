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
| I | A shared card reveals a wallet or more than the user chose | The card's figures are frozen when shared, with no address, account id or email; amounts can be hidden; a share is read only by its unguessable id and can be revoked (ADR-0163, ADR-0183) |
| I | Third-party text runs as markup | Untrusted text is never rendered as HTML; names are normalized and lookalikes flagged (ADR-0035) |
| D | Expensive requests exhaust the api | Limits per user, keyset pagination, load shedding (ADR-0055, ADR-0060, ADR-0072) |
| D | Searches force upstream refreshes | A search queues each stale pool once, single flight, batched into one Multicall per chain per interval (ADR-0180) |
| E | A user reaches maintainer actions | The api has none: they live in the admin app, on the tailnet only, behind a tailnet identity, a passkey per action and the audit log (ADR-0173) |

## Transactions and signing

| | Threat | Answer |
| --- | --- | --- |
| T | A transaction does something other than what the user saw | Decoded, validated and simulated from fresh state; exact approvals; recipients checked (ADR-0112) |
| T | A malicious token or hook traps funds | Buy-and-sell simulation; honeypots and suspect tokens blocked; before-swap hooks fail closed (ADR-0110) |
| T | Front-running of exposed operations | Private submission where the chain has a path, Robinhood through its sequencer; elsewhere public with the simulated minimum output and deadline (ADR-0179) |
| T | Signed bytes sent to `/confirm` differ from the reviewed transaction | The api decodes the bytes and compares them with the operation's confirmed review and bounds before sending; a mismatch is refused (ADR-0111, ADR-0183) |
| E | A compromised server signs for users | No authorization key on users' wallets; every signature follows the user's confirmation (ADR-0111) |
| E | A compromised automation signer drains wallets | Only for users who opted in, within each user's policy: their own protocols' contracts, their own wallets as recipients, caps; removable by the user; a global kill switch (ADR-0167) |
| E | A fee step pays an attacker | Validation accepts only the configured fee address, for the exact reviewed amount (ADR-0142, ADR-0145) |
| R | A retry sends twice | Idempotent operations; signed bytes stored before broadcast (ADR-0117) |
| T | A bridge provider reports an arrival that did not happen | The destination leg is read on its own chain; an arrival that cannot be proven stays unknown, never done (ADR-0113) |
| I | A private send leaks to the public mempool | Only private paths shown to keep a send out of public nodes before its block (Flashbots on Ethereum, bloXroute and BlockRazor on BSC, `invictus-research/2026-10-etl-e2e`); a fast path that accepts without validating is never trusted: simulation before, receipt after (ADR-0112, ADR-0113, ADR-0179) |
| T | A trader's record is inflated by watched wallets, a wallet shared between accounts, or partly valued results | Only signing wallets the trader published count; one account per signing address; only fully valued results; a period since listing (ADR-0176) |
| E | A trader baits copiers into a thin pool or a trap token, then sells into their copies | A copy is skipped when the price moved past the follower's limit or the token fails the checks of ADR-0110; copies stay within the follower's caps and filters (ADR-0176) |
| E | Copies trigger copies in a loop | A trader action that was itself a copy is never copied (ADR-0176) |
| I | A published record reveals the trader's wallets | Opt-in with a consent that says so; shown by alias or public id; a display delay the trader sets (ADR-0176) |
| T | A provider's route carries a fee recipient or amount other than the one asked | The router call is decoded and the simulation must show exactly the reviewed fee to the configured fee address; otherwise the route is dropped (ADR-0112, ADR-0186) |
| T | The provider's own fee grows after the quote, so the user pays more than the rate | The ask is recomputed from the built route's reported fee; a route whose fee is above the rate is not offered (ADR-0186) |
| E | The automation signer sends more than its share of collected fees to the fee address | The policy allows only the fee address and caps per transaction and day; daily reconciliation checks each automation charge against its collect (ADR-0167, ADR-0186) |
| R | A fee is charged with no record, or recorded without being paid | Charges matched to transfers into the fee addresses by transaction hash, reconciled daily to the last unit; a difference stops reward credit (ADR-0186) |
| S | A user refers their own account or wallets to collect referral credit | A code is refused for the same account, a linked wallet or a funding wallet; clusters flagged; cashback is below the fee it comes from (ADR-0143, ADR-0186) |
| E | A claim is paid twice or to the wrong address | One payout per claim, only to the claimant's own wallet; marked paid only when the on-chain recipient, asset and amount match (ADR-0144, ADR-0187) |
| E | The payout wallet's server signer is stolen | Its policy allows only USDC transfers under a daily cap, and it holds about a week of claims; revenue stays on the 1-of-1 fee address held by a hardware wallet (ADR-0187) |
| D | The fee address's single hardware wallet is lost | Its backup is kept apart; weekly sweeps keep unswept fees small; the threshold rises to 2-of-3 when the owner decides (ADR-0187) |

Residual: a compromised page script can still ask for a signature the user confirms (ADR-0133); review popups stay on
by default. Followers carry the market risk of the traders they copy; the risk notice says so.

## Server → RPC providers and third parties

| | Threat | Answer |
| --- | --- | --- |
| S | A provider answers with another block's state | Reads pinned by hash or number and proven by the block's timestamp (ADR-0088) |
| T | A provider omits or invents logs | Safe-range re-reads, reorg checks by hash, cross-operator halt detection (ADR-0089, ADR-0095) |
| T | A lookalike pool or token poses as a real one | Factory verification, trust tiers, issuance (ADR-0101, ADR-0106) |
| T | An adapter decodes or values a position wrongly | ABIs and IDLs only from verified sources, committed with their match (ADR-0100); positions proven exact against the contracts, golden vectors, an hourly sample check (ADR-0102) |
| T | Wash trading or a provider's figure lifts a pool in the lists | Scores from stored chain signals only; blocked tokens never rank (ADR-0110, ADR-0181) |
| T | A node answers a zero time or renumbers a block's logs | Time from the block header when a log's is missing or zero; events identified by transaction hash and ordinal within it (ADR-0184) |
| T | A preconfirmed swap is never sealed | Shown `provisional` until its block is read, withdrawn after two blocks; never stored, alerted on or quoted from (ADR-0185) |
| I | Keys leak in errors | Errors never contain URLs or keys (ADR-0087) |
| S | A user URL reaches internal addresses (SSRF) | The guarded fetch; user endpoints only broadcast (ADR-0036, ADR-0182) |
| D | A provider fails or rate-limits | Tiers, breakers, bulkheads, last good value with its state (ADR-0058, ADR-0182) |
| T | A provider's figure is wrong or stale | Chain data is the record; a provider fills only what the chain lacks, with its source and time, and a price beyond 0.5% of ours is shown as disputed (ADR-0177) |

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
| T | One person moves treasury funds | The fee address is 1-of-1 on the owner's hardware wallet until the owner raises it to 2-of-3 (ADR-0187); the payout wallet can send only USDC under a daily cap; claims proven on chain (ADR-0144) |

## Telegram

| | Threat | Answer |
| --- | --- | --- |
| S | The bot acts for the wrong user | Service credential plus the linked Telegram identity, checked by the api (ADR-0149) |
| I | The delivery routes leak another user's alerts | `/v1/telegram/deliveries` answers only to the service credential, each delivery bound to its linked identity (ADR-0183) |
| E | A bot compromise reaches data or keys | The bot holds no keys and no database or queue access (ADR-0149) |
