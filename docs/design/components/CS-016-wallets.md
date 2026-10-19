# CS-016: wallets

- Path: `packages/wallets`
- Status: Planned, no code yet
- Satisfies: FR-080, FR-084, FR-085, FR-086, FR-087; NFR-030, NFR-032
- Constrained by: ADR-0026, ADR-0027, ADR-0028, ADR-0029, ADR-0030, ADR-0111, ADR-0147

## Responsibility

The Privy server SDK: wallet creation and import through Privy, linked accounts, and verification of Privy tokens.

## Interface

- Create a wallet; list an account's wallets; verify a session token.

## Depends on

`core`, `config`; Privy (DI-001). Imported only by the api.

## Invariants

- INVICTUS holds no user key and no authorization key on users' wallets (ADR-0111); ADR-0005's "signing authority" is
  read as this narrower role until the owner reconciles the two.
- At most five wallets per family; import and export only through Privy's own flow, after a step-up.
