# WP-29: Share cards

- Milestone: 0.5
- Stage: render
- Tier: standard
- Components: [CS-001](../design/components/CS-001-web.md), [CS-002](../design/components/CS-002-api.md)
- Needs: [WP-21](WP-21-position-detail.md)
- Delivers: FR-104, FR-105, US-012
- Constrained by: ADR-0140, ADR-0163, ADR-0183

## Goal

Let users share a card whose figures freeze when shared, with a server-rendered preview image, and download animated
replays drawn in the browser.

## Scope

In:

- `POST /v1/me/shares`, `DELETE /v1/me/shares/{id}`, public `GET /v1/shares/{id}`; `account.shares`.
- Share page and preview image rendered by the web app with `next/og` (ADR-0140).
- Replay animation encoded in the browser with WebCodecs; nothing uploaded (ADR-0163).

Out:

- Nothing beyond what is listed under In.

## Read first

- ADR-0140, ADR-0163; US-012; threat row on shared cards.

## Steps

1. Freeze a card's figures in `account.shares` when shared, for the kinds of FR-104 (position, period, portfolio,
   calendar), without address, account id or email; amounts hidden if chosen.
2. Serve shares only by id; a revoked share answers gone.
3. Render the share page with its metadata, and its preview image on the server with `next/og`; a position's card is
   its preview image (ADR-0140).
4. Draw replays in the browser from the position's own data: the 96-point replay of a closed EVM position or the
   candles of an open one; on Solana only when the pool was followed for the position's whole life, otherwise no
   replay; the closing frame carries the referral code (ADR-0163).
5. Encode with WebCodecs; where the browser cannot, fall back to the image card.

## Pull requests

| # | Branch | Holds |
| --- | --- | --- |
| 1 | `feat/api-shares` | routes and table |
| 2 | `feat/web-share` | page, preview, replay |

## Tests

| Test | Level | Proves |
| --- | --- | --- |
| US-012: the link preview shows the card | browser | US-012 |
| A card never contains an address | unit | ADR-0163 |
| A Solana position whose pool was not followed for its whole life offers no replay | unit | FR-105 |

## Done when

- [ ] US-012 passes.

## Security

- Threat row "A shared card reveals a wallet".

## Risks and rollback

- Rollback: revoke shares; the route answers gone.
