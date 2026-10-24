# DI-001: Privy

- Status: Planned, no code yet
- Satisfies: FR-054, FR-080, FR-082, FR-084, FR-085, FR-086, FR-087; NFR-030, NFR-032
- Constrained by: ADR-0026, ADR-0027, ADR-0028, ADR-0029, ADR-0165, ADR-0166, ADR-0167, ADR-0168

## Purpose

Identity, sign-in and embedded wallets.

## Interface used

Sign-in with Google, Telegram or an external wallet; JWTs verified by the api; embedded wallets that sign in the browser
after the user's confirmation; key export on Privy's origin; key import through `importWallet` on an isolated page
(ADR-0166); multi-factor by passkey or authenticator app, verified within Privy's window (ADR-0165); signers bound by
policies, for automation only (ADR-0167).

## Data exchanged

Account and linked-account ids, wallet addresses, policies. An imported key passes through the import page's memory to
Privy and nowhere else; otherwise private keys never leave Privy.

## Risks and constraints

A Privy outage stops sign-in and signing with embedded wallets. Privy's terms make INVICTUS responsible for clear notice
and consent for signers, and its acceptable use policy excludes sanctioned places and persons (ADR-0168). Still
confirmed in a sandbox: whether the refresh lifetime slides, the shortest multi-factor window, import per family.

For fees (ADR-0186, [fees](../fees.md)), read in Privy's documentation on 2026-10-22:

- Atomic batches: `wallet_sendCalls` upgrades the embedded wallet by EIP-7702 to a Kernel account, client-side or
  from the server, optionally gas-sponsored. To confirm per chain: 7702 support and Kernel's deployment on Robinhood,
  Arc and HyperEVM; without them a chain uses steps one by one.
- Policies: contract allowlists, function names, native and ERC-20 amount caps, `chain_id`; rolling caps of 1 to 72
  hours on EVM. Not documented, to confirm: an ERC-20 recipient condition, whether policies govern `wallet_sendCalls`
  batches, rolling caps for SPL tokens.
- Solana policies: program allowlists, system transfer destinations, SPL mint and amount. An address condition fails
  when the address sits in a lookup table, so fee accounts stay in a transaction's static keys; an SPL recipient
  condition is not documented.
- A candidate for ADR-0187's payout wallet: a Privy server wallet whose policy allows only USDC `transfer` calls
  under a rolling daily cap (documented for ERC-20 amounts; the recipient condition to confirm).
- Not Privy's part: the fee inside a provider's route, Jito bundles and landing (INVICTUS sends the signed bytes), the
  fee addresses (Safe, Squads, ADR-0187), and linked external wallets, which batch only if they support
  EIP-5792.

## Replacing it

Another embedded-wallet provider with the same custody model; the wallets package is its only server-side user.
