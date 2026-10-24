# User stories

The journeys a release must carry end to end, each with acceptance criteria that tests name (ADR-0151). "LP" is the
professional liquidity provider of [functional.md](functional.md); "maintainer" is defined in ADR-0173.

## US-001 Find pools worth providing to

As an LP, I want to rank and filter pools across chains, so that I find where to deploy liquidity.
Implements FR-001, FR-002, FR-003, FR-004, FR-121.

- Given the directory on one chain or all chains, when I choose a timeframe, then volume, fees, price change and trend
  follow it, and every column sorts.
- Given a pool whose TVL could not be read, when the row renders, then TVL shows unavailable with its reason, never 0.
- Given a filter by protocol and minimum TVL, when I share the URL, then the same list opens for the recipient.

## US-002 Open a pool from anything I paste

As an LP, I want to paste an address or a link from an explorer, Uniswap or DexScreener, so that I reach the pool
without searching by hand. Implements FR-005, FR-010, FR-020.

- Given a pasted link from a listed host, when I submit it, then INVICTUS resolves it to its own pool or token page
  without the server fetching the link.
- Given a link from any other host, when I submit it, then it is refused with the reason.
- Given a token address, when I open it, then the token page lists every pool of that token.

## US-003 Read a pool live before acting

As an LP, I want live price, candles, depth, analytics and a range estimate, so that I decide on facts.
Implements FR-021 to FR-027, FR-029.

- Given an open pool page, when a swap lands in the pool, then the price and forming candle update within one second
  of the api receiving it (NFR-004).
- Given a range I draw, when I ask for the estimate, then it shows the share of past time in range and value against
  holding, labelled as an estimate over the stated window, with no fee forecast.
- Given the pool's chain halts, when the head stops for 30 s, then the price shows "chain halted since" with the head's
  time (ADR-0089).

## US-004 Get in and fund my wallet

As a new user with an invitation, I want to sign in, get a wallet and fund it, so that I can act.
Implements FR-080, FR-081, FR-084, FR-085, FR-088, FR-110, FR-114.

- Given no invitation, when I sign in, then I see that access is by invitation and nothing else is created.
- Given an invitation, when I sign in with Google, Telegram or an external wallet, then I pass Turnstile, accept the
  terms and risk notice, get an embedded wallet and see its Receive address and QR code.
- Given my first wallet, when it is created, then I am asked to enrol multi-factor authentication.

## US-005 Open a position with one token

As an LP, I want to zap into a range with one token after a review that shows everything, so that I sign knowing the
outcome. Implements FR-040, FR-041, FR-047, FR-048, FR-051, FR-052, FR-053, FR-082.

- Given a zap, when I open the review, then it shows amounts in and out, minimum received, route, price impact, every
  fee, gas including any L1 part, the simulated balance changes and whether it is sent privately.
- Given the review, when I confirm once, then every transaction of the operation is signed without another popup, and
  amounts come from a fresh simulation; if that simulation leaves the confirmed bounds, I must confirm again.
- Given a honeypot or `suspect` token, when I open the review, then the deposit is blocked and no setting lifts it.
- Given an action not proven on that chain and protocol, when I look for it, then it is disabled with the reason.

## US-006 Close, collect or rebalance a position

As an LP, I want to close, collect fees or move a position to a new range in one step, so that I manage it without
leaving the terminal. Implements FR-044, FR-045, FR-046.

- Given an open position, when I rebalance, then one review covers the close, the swaps and the reopen, and one
  confirmation covers them all.
- Given a pool whose hook blocks a withdrawal, when the simulation runs, then the review shows the failure before I
  confirm.

## US-007 Know what happened to my transaction

As an LP, I want each operation's true status, so that I never send twice or guess. Implements FR-050, FR-064.

- Given a send whose answer was lost, when I retry, then the same signed bytes are rebroadcast and no second
  transaction exists for the action.
- Given an included transaction, when the chain finalizes it, then the status moves to finalized by that chain's own
  signal; a reorg returns it to pending.
- Given a chain whose drop deadline is not measured, when a transaction stays unseen, then it stays pending and its
  nonce is not reused (ADR-0113).

## US-008 Measure my positions against holding

As an LP, I want each position's result split into fees, price effect and costs, against simply holding, so that I
know what actually earned. Implements FR-060 to FR-063, FR-071.

- Given an open position, when it renders, then range state, value and uncollected fees match the contract within
  rounding (NFR-021).
- Given a result, when I open its breakdown, then fees earned, price effect and costs add up exactly to the net.
- Given a wrong cost basis, when I correct it, then a new ledger entry records the correction and the old one remains.

## US-009 See my whole history, including what I did elsewhere

As an LP, I want my portfolio to include positions opened and closed outside INVICTUS, so that my record is complete.
Implements FR-067 to FR-070, FR-072, FR-085, FR-086.

- Given an added wallet with past positions, when the backfill finishes, then closed positions show their exit valued at
  the prices of their blocks, and open ones come first.
- Given a closed EVM position, when I open it, then its replay shows the pool price at 96 points over its life.
- Given five wallets of a family, when I add a sixth, then it is refused with the reason.

## US-010 Move funds between my wallets and out

As an LP, I want to send, transfer, distribute and consolidate within a family, so that I manage my funds in one place.
Implements FR-084, FR-089, FR-090.

- Given a send to an address outside my wallets, when I confirm, then a fresh step-up is required.
- Given an address in another chain's format, when I enter it, then it is refused before any review.
- Given a distribution, when I review it, then each wallet's amount is shown and the gas reserve kept if set.

## US-011 Be told when a position needs me, even offline

As an LP, I want alerts on the web and on Telegram, so that I act when a position leaves its range.
Implements FR-100, FR-103, FR-106.

- Given an out-of-range alert on a position and no open tab, when the price crosses the range, then the alert reaches
  the in-app inbox and, if enabled, Telegram.
- Given quiet hours, when an alert fires inside them, then it is held for the inbox only.

## US-012 Share a result

As an LP, I want an image card of a position or period, so that I can share my result. Implements FR-104.

- Given a closed position, when I share it, then the server renders its card as an image and its link preview shows it.

## US-013 Earn and claim rewards

As a user, I want tiers, referral credit and cashback I can claim, so that using and referring INVICTUS pays back.
Implements FR-111, FR-112, FR-113.

- Given fees I paid, when my lifetime volume crosses a tier, then the lower swap fee and higher cashback apply to my
  next review.
- Given I joined with a referrer's code, when I open or close a position within 90 days, then the review shows 10% off
  the platform fee (ADR-0188).
- Given claimable credit of at least $10, when I claim, then it is paid from the payout wallet and shows paid only after
  that transaction is proven on chain (ADR-0187).

## US-014 Control my personal data

As a user, I want to see, export and erase my personal data, so that my rights under the PDP law and the GDPR hold.
Implements FR-095.

- Given a verified erasure request, when 3×24 hours pass, then my personal data is gone from INVICTUS and its
  processors, and only my account's UUID remains.
- Given analytics consent withdrawn, when I continue, then no analytics event is sent.

## US-015 Run the gate and pay claims as a maintainer

As a maintainer, I want to manage access, fees and claims through the admin API, so that operations need no database
access. Implements FR-110, FR-115.

- Given an action of the admin API, when I call it, then a fresh step-up is required and the action is written to the
  audit log.
- Given a claim, when I enter a transaction hash that pays another amount, then it is not marked paid.

## US-016 Follow and copy a trader

As an LP, I want to find traders whose published results are real and copy them within limits I set, so that I can
learn from and act on what works. Implements FR-117, FR-118.

- Given a trader whose record counts a wallet they only watch, when the ranking is computed, then that wallet's results
  are left out.
- Given a copy limit of $500 per position and a trader who opens a $10,000 position, when I copy them, then my copy is
  at most $500.
- Given a price that moved beyond my limit since the trader acted, when the copy is decided, then it is skipped and I
  see why.
