# Fees and rewards

How the fees of ADR-0186 (accepted 2026-10-22) are taken on chain, checked, recorded and paid out; its open items are
gap G-17. The money moves through providers'
routers and INVICTUS's own transactions only; INVICTUS deploys no contract.

<!-- diagram: fees-flow -->
```mermaid
%% Where each fee is taken and where it goes: swap, platform, automation, rewards and claims. ADR-0142, ADR-0143, ADR-0144, ADR-0145, ADR-0186, ADR-0187, ADR-0188.
flowchart LR
  user[User wallet]
  subgraph route[Winning provider route, one transaction]
    router[Provider router or Jupiter build]
    pools[DEX pools]
  end
  subgraph position[Position action]
    zap[Zap open or close]
    auto[Automated claim, compound or close]
  end
  fee[(Fee address: 1-of-1 Safe, same on six chains, and a Squads vault)]
  provider[(Provider's own fee)]
  ledger[(fee_charges)]
  rewards[(reward entries and totals)]
  payout[(Payout wallet per chain: about a week of claims, daily cap)]

  user -->|input| router
  router --> pools
  pools -->|output minus fees| user
  router -->|swap fee: rate minus provider fee| fee
  router -->|provider fee, if any| provider
  zap -->|platform fee 0.10 percent, from 0.10 USD, in the swap leg or a batched transfer| fee
  auto -->|3, 5 or 8 percent of collected fees and incentives| fee
  fee -.->|indexer reads the transfer| ledger
  ledger -->|platform fee only| rewards
  fee -->|weekly refill, one signature| payout
  rewards -->|claim from 10 USD| payout
  payout -->|worker pays in USDC, verified on chain| user
```

## Fee schedule

Every fee rate is one versioned document in `execution.fee_schedules.data` (ADR-0142), edited in the admin app with
step-up (ADR-0030). Referral levels, cashback, the rewards cap and the claim minimum stay in `reward.programs` with the
other reward rules ([data model](data-model.md)): `levelShareBps` 20–35% in steps of 3, `levelVolumeUsd`, partner 50%,
indirect 2%, a referred user's 10% discount for 90 days, cashback 0–10% by tier, cap 60%, claims from $10 (ADR-0186,
ADR-0188). A review reads the schedule once and copies
`schedule_from` into each charge, so a later change never moves a charge already shown.

```json
{
  "swapBps": { "pegged": 0, "high": 10, "mid": 15, "low": 25, "micro": 30, "fresh": 50 },
  "categoryUsd": { "high": 500000000, "mid": 20000000, "low": 1000000 },
  "freshDays": 7,
  "volumeTierMultiplierPct": [100, 100, 95, 90, 85, 80],
  "platform": { "bps": 10, "minUsd": "0.10" },
  "automationBps": { "basic": 300, "active": 500, "agent": 800 },
  "automationMinUsd": "0.01"
}
```

## Token category

- The worker classifies each token on its refresh tier (ADR-0180) into `asset.tokens.fee_category`:
  - `pegged` when the pair is native and wrapped, two stablecoins of one currency, or native or stable on both sides
    (the registry's groups and `equivalent_id`, ADR-0106);
  - `fresh` when its first pool is under `freshDays` old;
  - otherwise by market cap, FDV when none (DexScreener `tokens/v1`, DI-005), against `categoryUsd`.
- A token with neither market cap nor FDV is `micro`, and the review says the cap is unavailable.
- A pair takes the category of its non-pegged token; two non-pegged tokens take the higher rate.
- The review reads the stored category, refreshes it when older than an hour, and freezes it in the review.
- ADR-0106 still decides whether a token may be traded at all; the category only prices it.

## Swap

The rate is `swapBps[category] × volumeTierMultiplierPct[tier] / 100`, rounded down to a whole basis point, zero with an
exemption. INVICTUS asks the winning provider for `ask = rate − providerFeeBps` through its integrator fee, paid to the
fee address of the chain (ADR-0145). The user pays the rate in all.

| Provider | Chains | Fee parameters | Fee token | Shows on chain as |
| --- | --- | --- | --- | --- |
| KyberSwap | six EVM | `feeAmount`, `isInBps`, `chargeFeeBy`, `feeReceiver` | input or output | a transfer from the router to the fee address |
| Uniswap API | Ethereum, BSC, Base, Robinhood, Arc | `integratorFees: [{bips, recipient}]` | output | a second output (`fee: INTEGRATOR`) to the fee address |
| 0x | EVM | `swapFeeBps`, `swapFeeRecipient`, `swapFeeToken` | the token named | a transfer to the fee address |
| Relay | EVM, Solana | `appFees: [{recipient, fee}]` | input | an app fee to the recipient |
| LI.FI | all seven | `fee`, once its portal holds the fee wallet | input | collected by its fee contract (to confirm) |
| Jupiter `/build` | Solana | `platformFeeBps`, `feeAccount` | the fee account's mint | a token transfer to the fee vault's account |
| Jupiter `/order` | Solana | `referralAccount`, `referralFee` 50–255 bps, 20% to Jupiter | SOL or stable first | used only when the rate is 50 bps or more, else no fee |

1. **Quote.** Every provider is quoted at once with its `ask`, from a table of each provider's own fee per chain that
   the responses keep current (0x 15 bps, LI.FI 25 bps, Relay by quote). The outputs are then net of both fees.
2. **Rank.** A provider whose own fee is above the rate is dropped. Routes rank by the user's cost before our fee;
   within 1 bp the one that leaves INVICTUS more wins (`2026-10-swap-ranking`).
3. **Build** the winner with its fee parameters. When its reported fee differs from the table, the `ask` is recomputed
   and the route rebuilt once.
4. **Decode** the router call (ADR-0112): router address on the allowlist, method, tokens, amount, minimum output,
   recipient, and the fee recipient and amount. A route whose call cannot be decoded is not offered. Decoders ship per
   router: KyberSwap's MetaAggregationRouterV2, Uniswap's UniversalRouter and Jupiter's instructions first; 0x's Settler
   and Relay's contracts follow before those providers carry a fee.
5. **Approve** the exact amount: ERC-20 `approve` to the router or allowance holder, Permit2 with the amount and a 30
   minute expiry for Uniswap.
6. **Simulate** the exact bytes at the latest block (`eth_simulateV1` with transfer tracing, `debug_traceCall` where it
   is missing; `simulateTransaction` with token balances on Solana). The balance changes must show: the user pays the
   input, receives at least the minimum, the fee address receives the reviewed fee, and no asset of the user goes
   anywhere else.
7. **Review** shows one fee line, provider fee included, and writes the `fee_charges` row with `charged_at` empty.

On EVM the fee token is always an ERC-20 (a wrapped native counts) so that every fee is a `Transfer` log; a native
input is charged on the output side. On Solana the fee vault holds token accounts for USDC, USDT and wrapped SOL only;
a fee in another mint is taken from the input side or as a transfer instruction in SOL or USDC.

<!-- diagram: fees-swap -->
```mermaid
%% A swap with INVICTUS's fee inside the winning route, from quote to reconciliation. ADR-0112, ADR-0142, ADR-0145, ADR-0186.
sequenceDiagram
  autonumber
  participant W as web
  participant A as api
  participant T as transactions
  participant P as providers
  participant R as RPC simulate
  participant U as user wallet
  participant I as indexer
  participant K as worker

  W->>A: POST review for a swap
  A->>T: rate from fee schedule, user tier and token category
  T->>P: quote every provider with ask = rate minus its known fee
  P-->>T: outputs net of both fees, provider fee reported
  T->>T: drop providers whose fee is above the rate, rank by user cost, 1 bp tie to our margin
  T->>P: build the winner with its integrator fee to the fee address
  T->>T: decode router call: tokens, amount, minimum, recipient, fee recipient and amount
  T->>R: simulate exact bytes with transfer tracing
  R-->>T: balance changes
  T->>T: user pays input, gets at least minimum, fee address gets the exact fee, nothing else leaves
  T-->>A: review with one fee line, write fee_charges with charged_at empty
  A-->>W: review
  W->>U: user confirms and signs
  U->>I: transaction lands
  I->>K: transfer to the fee address seen
  K->>K: match by transaction hash, set charged_at and amount, failed transaction charges nothing
  K->>K: daily reconciliation of fee_charges against fee address inflows per chain and token
```

## Opening and closing positions

The platform fee is `bps × value`, at least `minUsd` and with no maximum, the same at every tier (ADR-0188), charged
when a position opens and when it closes, whole or in part. A zap's own swap pays no swap fee.

- **With a swap leg**, the platform fee rides in it as the integrator fee: KyberSwap takes the exact amount
  (`isInBps=false`); the others take `floor(fee / swap × 10,000)` bps, and the review shows the amount that yields. A leg
  too small for the provider's maximum fee falls back to a transfer.
- **EVM, embedded wallet (Privy, EIP-7702):** one atomic batch through `wallet_sendCalls` (EIP-5792): exact approvals,
  the swap with the fee, the mint or increase; on close, decrease and collect, then the swap with the fee or a
  `transfer` of the fee to the fee address.
- **EVM, linked wallet without atomic batching:** the steps of ADR-0111 one by one; the fee rides in the swap leg when
  there is one, otherwise it is a fee step sent after the action is confirmed (ADR-0142). A declined fee step is
  recorded as declined.
- **Solana:** one versioned transaction with lookup tables: compute budget, Jupiter `/build` instructions with the fee,
  the protocol's add or remove instructions, a transfer when no swap carries the fee, and the landing tip (Helius
  Sender). Over 1,232 bytes, the parts go as one Jito bundle so they land together or not at all.

## Automation

Automation runs only for embedded wallets with the user's policy (ADR-0167), from the worker's automation role.

1. The worker simulates the collect (LP fees and incentive rewards) and reads the collected amounts from the balance
   changes.
2. The fee is `floor(collected × automationBps[kind] / 10,000)` per token, `kind` being the strategy the user turned on
   (basic, active, agent). Under `automationMinUsd` of value, nothing is charged.
3. One transaction carries the collect, the fee transfers to the fee address and the compound, rebalance or close: a
   batch on EVM (EIP-7702), instructions on Solana. Rebalancing's own swap carries no fee.
4. The signer's policy allows the enabled protocols' contracts and methods, ERC-20 and SPL transfers only to the fee
   address and its token accounts, and a cap per transaction and per day. The policy cannot compute a share of what was
   collected, so the worker computes it and daily reconciliation checks every automation charge against its collect.

A limit order's fill (1.1) is a swap built by the worker with the fee of its category.

Where Privy's documentation leaves a control unproven (an ERC-20 or SPL recipient condition, policies over batches,
daily caps for SPL), the worker's own validation (ADR-0112) and daily reconciliation are the control, and automation
waits on that chain until a sandbox test settles it ([DI-001](interfaces/DI-001-privy.md)).

## Confirmation, ledger and reconciliation

- A charge is unique on (operation, fee kind, token). It carries the rate, the schedule, the category, the provider and
  its fee, the asked basis points, how it was collected and the transaction hash.
- The indexer follows the fee addresses: `Transfer` logs with the fee address as `to` on EVM, token balance changes of
  the fee vault's accounts on Solana. A transfer is matched to its charge by transaction hash; the charge gets
  `charged_at` and the amount on chain. A failed transaction charges nothing (ADR-0142).
- Daily, the worker sums the charges per chain and token and compares them with the fee addresses' inflows to the last
  unit (NFR-023); any difference raises an alert and stops new reward credit until it is explained.
- A charge's USD value is our price at the charge (ADR-0024); without one it is `unavailable` and rewards wait for it.

## Rewards

- A confirmed **platform** charge emits an outbox event (ADR-0050). The worker credits, from that charge only:
  - the referrer: the level's share from `reward.programs`, or a partner or beta share from `referral_overrides`;
  - the referrer's referrer: the indirect share;
  - the user's own cashback by tier;
  - trimmed so that these and the referred user's discount stay within the rewards cap, cashback first, then the
    indirect share (ADR-0188).
- A user who attached a code directly pays 10% less platform fee for 90 days from `referrals.attached_at`; the review
  shows the discount, and rewards are computed on the fee before it (ADR-0188).
- Credits are `reward.entries` rows unique on (charge, kind); `reward.totals` moves by `revision`. Swap and automation
  charges credit points only (ADR-0143), never money.
- Every 30 days a job sets each referrer's level from the USD volume of operations by the users they referred: up to
  any level the volume reaches, down at most one level.
- Self-referral is refused when the code belongs to the same account, a linked wallet or a wallet that funded the
  user's; such clusters are flagged for a maintainer. Cashback is always below the fee it comes from, so wash trading
  cannot earn it back.
- A claim from the program's minimum is paid by the worker in USDC from the payout wallet to the claimant's own wallet and
  marked `paid` only when recipient, asset and amount match on chain (ADR-0144, ADR-0187). A claim above the daily cap
  or the wallet's balance waits for the weekly refill, and the user is told.
- Cashback and referral credit stay off until the legal reading (G-07).

## Fee address and payout wallet

- The fee address (ADR-0187) is a 1-of-1 Safe with the owner's hardware wallet, deployed through Safe's factory with a
  mined `saltNonce` so that one address is the same on all six EVM chains, and a 1-of-1 Squads vault on Solana. It
  only receives; its threshold rises to 2-of-3 when the owner decides, at the same address. Before launch the Solana
  vault gets token accounts for USDC, USDT and wrapped SOL, and Jupiter's and LI.FI's fee settings point at them.
- The payout wallet of each chain is signed by the worker through a server signer whose policy allows only USDC
  transfers under a daily cap; it holds about one week of expected claims.
- Weekly, the owner signs one batch on each fee address: swap tokens other than USDC into USDC through the same routes,
  refill the payout wallet, and keep gas on it.

## Data model changes

| Table | Change |
| --- | --- |
| `execution.fee_charges` | add `category`, `provider`, `provider_fee_bps`, `asked_bps`, `collection` (`integrator`, `batched_transfer`, `fee_step`, `automation`), `tx_hash`, `declined_at`; `fee_kind` takes `swap`, `platform`, `automation`; unique (operation, fee kind, token) |
| `asset.tokens` | add `fee_category`, `fee_category_at` |
| `execution.fee_schedules` | `data` as above, `schema_version` 2 |
| `reward.referral_overrides` | holds level 7 partners and beta testers |

## Failure modes

| Case | Outcome |
| --- | --- |
| The provider returns another fee recipient or amount | decoding or simulation fails; the route is dropped |
| The provider's own fee changes between quote and build | the ask is recomputed and rebuilt once, otherwise the next route |
| The transaction reverts or expires | no charge; the row stays without `charged_at` and is closed as failed |
| A linked wallet declines a fee step | recorded as declined; the owner decides what follows (open) |
| A fee lands that matches no charge | reconciliation alert; no reward credit until explained |
| No market cap for a token | `micro` rate, the review says the cap is unavailable |
| The automation fee would exceed the policy's daily cap | the action waits for the next day and the user is told |

## Tests and rollout

| Test | Level | Proves |
| --- | --- | --- |
| Rate, multiplier, rounding, clamp and the rewards cap with the referral discount on edge values | unit | ADR-0186, ADR-0188, NFR-023 |
| Each router decoder on recorded calls with and without our fee | unit | ADR-0112 |
| A KyberSwap and a Uniswap route with our fee, executed on a mainnet fork (anvil): the fee address gains exactly the reviewed amount | integration | FR-052 |
| A Jupiter `/build` swap with our fee on a cloned-mainnet Solana validator: the fee vault account gains exactly the reviewed amount | integration | FR-052 |
| A fee to any address but the configured one fails validation | unit | ADR-0145 |
| Reconciliation finds a charge with no transfer and a transfer with no charge | integration | NFR-023 |
| A referral of the user's own account or funding wallet is refused | unit | FR-111 |
| A claim is paid once from the payout wallet and marked paid only when the on-chain transfer matches; one over the cap waits | integration | FR-111, FR-112 |

Rollout: the schedule starts with every rate at zero; rates are switched on per chain and then per provider after a
canary of $1 swaps from the test wallets to each fee address; the starting values are reset after a week of real
usage (ADR-0142).
