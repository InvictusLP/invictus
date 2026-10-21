# WP-25: Wallet actions

- Milestone: 0.4
- Stage: serve, render
- Tier: complex: moves money and keys
- Components: [CS-001](../design/components/CS-001-web.md), [CS-002](../design/components/CS-002-api.md),
  [CS-015](../design/components/CS-015-transactions.md), [CS-016](../design/components/CS-016-wallets.md)
- Needs: [WP-23](WP-23-wallets-and-sessions.md)
- Delivers: FR-049, FR-080, FR-085, FR-086, FR-087, FR-089, FR-090, US-010
- Constrained by: ADR-0026, ADR-0027, ADR-0028, ADR-0111, ADR-0112, ADR-0165, ADR-0166, ADR-0179

## Goal

Let users send, transfer, distribute and consolidate, review and revoke approvals, import and export keys, hold several
wallets and sign in with an external wallet.

## Scope

In:

- Operation kinds send, transfer, distribute, consolidate, revoke, export-key.
- Import on an isolated page (ADR-0166).
- Up to five wallets per family; rename, remove.
- External wallet sign-in.

Out:

- Bridge (WP-33).

## Read first

- ADR-0165, ADR-0166, ADR-0028; US-010.

## Steps

1. Validate every address in the token chain's format before any review; funds move only within a family (ADR-0166).
2. Build send, transfer, distribute and consolidate as operations: decoded, simulated, one confirmation (ADR-0111,
   ADR-0112); a distribution shows each wallet's amount and keeps the gas reserve if set; transfers go public
   (ADR-0179).
3. List approvals with their amounts; revoke is an operation.
4. Require a fresh step-up for a send out, key export, import and a change of wallets (ADR-0165).
5. Build the import route: a content security policy allowing only INVICTUS's and Privy's scripts, no analytics,
   replay or error reporting, no autocomplete; the key lives only in the page's memory, goes to Privy's
   `importWallet` and is cleared on any exit; errors show Privy's code, never the input; on per family after a
   sandbox run (ADR-0166).
6. Export a key only through Privy's flow after a step-up.
7. Manage up to five wallets per family: switch, rename, remove.
8. Add external wallet sign-in: that wallet signs only the sign-in message, and importing any account's sign-in wallet
   is refused (ADR-0028).

## Pull requests

| # | Branch | Holds |
| --- | --- | --- |
| 1 | `feat/transactions-transfers` | kinds |
| 2 | `feat/web-import-page` | isolated page |
| 3 | `feat/api-wallets-manage` | several wallets |

## Tests

| Test | Level | Proves |
| --- | --- | --- |
| US-010 | browser, fork | US-010 |
| The import page loads no other script | browser | ADR-0166 |
| Importing an address that is a sign-in wallet is refused | integration | FR-086 |
| A sixth wallet of a family is refused | unit | FR-085 |
| Revoking an approval sets it to zero on a fork | fork | FR-049 |
| External wallet sign-in passes Turnstile and opens the account | browser | FR-080 |
| Key export runs only after a fresh step-up, through Privy's flow | browser | FR-087 |

## Done when

- [ ] US-010 passes.

## Security

- Threat rows on import pages and stolen sessions.

## Risks and rollback

- Rollback: kinds switched off; keys never pass through INVICTUS.
