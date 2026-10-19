# DI-005: Market data and token facts

- Status: Planned, no code yet
- Satisfies: FR-001, FR-008, FR-009, FR-010, FR-093; NFR-013
- Constrained by: ADR-0107, ADR-0109, ADR-0164

## Purpose

Market caps, token metadata, logos, socials and tags.

## Interface used

CoinGecko and GeckoTerminal, CoinMarketCap Basic, DexScreener, Jupiter, GMGN; logos also from Trust Wallet assets and
token lists; IPFS through 4EVERLAND, Filebase and Pinata.

## Data exchanged

Token and pool addresses; no user data.

## Risks and constraints

Each used within its terms, with its attribution; a value carries its provider's maximum age. Market data never decides
a token's tier alone.

## Replacing it

Each field lists sources in order; a provider drops out of the order.
