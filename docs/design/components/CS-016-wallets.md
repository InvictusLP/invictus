# CS-016: wallets

- Path: `packages/wallets`
- Status: Planned, no code yet
- Satisfies: FR-054, FR-080, FR-084, FR-085, FR-086, FR-087; NFR-030, NFR-032
- Constrained by: ADR-0026, ADR-0027, ADR-0028, ADR-0029, ADR-0111, ADR-0165, ADR-0166, ADR-0167, ADR-0174

## Responsibility

The Privy server SDK: wallet creation and import through Privy, linked accounts, verification of Privy tokens and of
step-up signatures, and the automation signer's authorization key.

## Interface

- Create a wallet; list an account's wallets; verify a session token; verify a step-up signature over its challenge.
- Add a user's approved policy for automation; sign as the automation signer within it; check a signer is removed.

## Depends on

`core`, `config`; Privy (DI-001). Imported only by the api.

## Invariants

- INVICTUS holds no user key. The only key here is the automation signer's, bound by each user's approved policy and
  off until ADR-0167's legal review (ADR-0174).
- At most five wallets per family; import and export only through Privy's own flow, after a step-up.
