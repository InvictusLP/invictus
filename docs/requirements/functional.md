# Functional requirements

What a user (or a maintainer) can do. A requirement is met when the user can do it on a real screen with real data;
a component that works alone does not meet it. The target user is a professional liquidity provider who runs many
positions across chains, measures results against simply holding, and expects to see exactly what a transaction will
do before signing it.

Columns: **M** is the milestone (see [README](README.md)); **Decided by** lists the ADRs that make it buildable. A
note in *italics* is a condition on the requirement.

## Discover

| ID | Requirement | M | Decided by |
| --- | --- | --- | --- |
| FR-001 | A pool directory lists pools with Pool, Price, Trend, MCap, Age, TVL, Vol, Fees and APR, in that order, sortable by every column, with volume, fees, price change and trend following the timeframe (5m, 15m, 30m, 1h, 4h, 1d) | 0.1 | ADR-0091, ADR-0097, ADR-0105, ADR-0131, ADR-0177, ADR-0180 |
| FR-002 | Directory tabs Top, Trending and New, and filters for minimum TVL, minimum volume and timeframe | 0.2 | ADR-0091, ADR-0180, ADR-0129, ADR-0181 |
| FR-003 | Screener metrics (fee APR, volume to TVL, volatility) and filters by chain, protocol, fee tier, age and token | 0.2 | ADR-0097, ADR-0099 |
| FR-004 | An "All chains" view beside one chain's view | 0.2 | ADR-0084 |
| FR-005 | Search by token name, symbol, pool or token address, and by a pasted explorer, Uniswap or DexScreener link parsed against a fixed list of hosts; the server never fetches a pasted link | 0.2 | ADR-0101, ADR-0036, ADR-0180, ADR-0183 |
| FR-006 | A watchlist of pools | 0.2 | ADR-0129 |
| FR-007 | New pools appear on their own, once their factory is verified | 0.1 | ADR-0101 |
| FR-008 | Token names, symbols and logos, each labelled by who declared it | 0.1 | ADR-0101, ADR-0109, ADR-0177 |
| FR-009 | Launchpad and real-world-asset tags, shown with the launchpad's logo | 0.2 | ADR-0108, ADR-0109 |
| FR-010 | A token page listing every pool of one token, opened by a link with the token's address | 0.2 | ADR-0122, ADR-0140 |
| FR-011 | Saved views: filters, columns and sort | 1.3 | — |

## Pool workstation

| ID | Requirement | M | Decided by |
| --- | --- | --- | --- |
| FR-020 | A pool page per pool URL, with a switch to other pools of the same pair and an invert toggle that is a per-user view setting | 0.1 | ADR-0104, ADR-0122 |
| FR-021 | The headline price and market cap follow the base token's USD price; the pool price follows the pair in quote units; every price says what it is a price of | 0.1 | ADR-0104, ADR-0105 |
| FR-022 | Candles from 1 second to 1 day, with a USD mode | 0.1 | ADR-0097, ADR-0126, ADR-0178 |
| FR-023 | A liquidity depth chart | 0.1 | ADR-0091 |
| FR-024 | A live price and forming candle | 0.1 | ADR-0128 |
| FR-025 | A feed of recent swaps, without trader identity, and a distinct-trader count | 0.2 | ADR-0103 |
| FR-026 | Pool analytics: fee APR, volume to TVL, fees over time, realized volatility, liquidity concentration around the price, over the series INVICTUS keeps | 0.2 | ADR-0097 |
| FR-027 | A range estimate before depositing: share of past time in range and value against holding, labelled as an estimate from past data, over the series INVICTUS keeps | 0.2 | ADR-0097 |
| FR-028 | My range and positions drawn on the chart and the depth | 0.3 | ADR-0102 |
| FR-029 | The workstation layout: Pool, Chart and Trade panes, with Positions, Orders and Swaps tabs, adapting to tablet and phone | 0.1 | ADR-0125, ADR-0138 |
| FR-030 | Compare pools of a pair side by side; fee backtest over a past period | 1.2 | — |

## Liquidity actions

Every action here is complex (ADR-0152) and needs the owner's approval (ADR-0171).

| ID | Requirement | M | Decided by |
| --- | --- | --- | --- |
| FR-040 | A review before every action: exact amounts in and out, minimum received, route, price impact, every fee, gas, the simulated balance changes and whether it is sent privately | 0.1 | ADR-0111, ADR-0112, ADR-0115, ADR-0116, ADR-0134, ADR-0142 |
| FR-041 | Open a position with one token (zap in) or both tokens, with a range picker and presets | 0.1 | ADR-0102, ADR-0111 |
| FR-042 | Open a single-sided position | 0.4 | ADR-0102 |
| FR-043 | Add to a position | 0.4 | ADR-0111 |
| FR-044 | Close a position plainly or into one token (zap out); close all | 0.1 (all: 0.4) | ADR-0111 |
| FR-045 | Collect fees from one position or all at once | 0.4 | ADR-0111 |
| FR-046 | Rebalance by hand: a new range in one step (close, swap as needed, reopen) | 0.4 | ADR-0111, ADR-0112 |
| FR-047 | The best swap route inside a deposit or an exit | 0.1 | ADR-0107, ADR-0189 |
| FR-048 | A honeypot or `suspect` token blocks a deposit or swap; a sell tax, mint or freeze authority warns and needs an acknowledgement; a pool with a before-swap hook is shown as not checked | 0.4 | ADR-0106, ADR-0110 |
| FR-049 | Review and revoke token approvals | 0.4 | ADR-0112 |
| FR-050 | No double sends; an unclear outcome is resolved by reading the chain | 0.1 | ADR-0113, ADR-0117 |
| FR-051 | Swap and liquidity actions are sent privately where the chain has a private path | 0.1 | ADR-0179 |
| FR-052 | Swap, platform and automation fees, shown in the review and charged once; none on a failed action; per-user exemption | 1.0 | ADR-0142, ADR-0186 |
| FR-053 | An action not yet proven on its chain and protocol is shown disabled with the reason | 0.1 | ADR-0118 |
| FR-054 | Automation by rule: rebalancing, fee compounding, exit rules, bin reshaping, fee collection, through a signer the user approves and can remove | 1.1 | ADR-0167 *(off until its legal review, G-07)*, ADR-0183 |
| FR-055 | Protocol incentives: stake, unstake, claim rewards | 1.6 | — |

## Positions and portfolio

| ID | Requirement | M | Decided by |
| --- | --- | --- | --- |
| FR-060 | A positions list with range status, value and uncollected fees, including positions created elsewhere | 0.1 | ADR-0098, ADR-0102, ADR-0180 |
| FR-061 | A live result per position | 0.3 | ADR-0102, ADR-0146, ADR-0180 |
| FR-062 | A position detail: timeline of deposits, collections and withdrawals, fees over time, share of time in range, realized fee APR | 0.3 | ADR-0098 |
| FR-063 | A result breakdown: fees earned, price effect, costs, net, compared with simply holding | 0.3 | ADR-0146 |
| FR-064 | An activity log of every action with status, hash and cost | 0.3 | ADR-0113, ADR-0183 |
| FR-065 | Export positions, transactions and results as CSV | 0.3 | ADR-0072, ADR-0183 |
| FR-066 | Balances of each wallet, canonical and bridged shown apart | 0.3 | ADR-0106 |
| FR-067 | Portfolio pages: summary, performance over 7, 14 and 30 days, calendar, and wallets with the wallet actions | 0.3 | ADR-0098, ADR-0146 |
| FR-068 | Performance by token, pair, pool and position | 0.3 | ADR-0146 |
| FR-069 | Net worth and daily result over time | 0.3 | ADR-0098, ADR-0146 |
| FR-070 | History of positions closed elsewhere, with the exit valued at historical prices | 0.3 | ADR-0098 |
| FR-071 | Correct a position's cost basis by hand, as a new ledger entry | 0.3 | ADR-0146 |
| FR-072 | A closed position's replay of the pool price around its life (EVM) | 0.3 | ADR-0098 |
| FR-073 | Watch-only addresses; tax report formats | 1.3 | — |

## Wallet and account

| ID | Requirement | M | Decided by |
| --- | --- | --- | --- |
| FR-080 | Sign in with Google, Telegram or an external wallet, behind Turnstile | 0.1 (wallet: 0.4) | ADR-0027, ADR-0028 |
| FR-081 | First run: sign in, wallet, risk notice, then Receive to fund the wallet | 1.0 | ADR-0068, ADR-0079 |
| FR-082 | Confirm an operation once in the app, with the review popup on by default and a setting to turn it off | 0.1 | ADR-0111 |
| FR-083 | Sessions: list logged-in devices, revoke one, log out, end all | 0.3 | ADR-0029 |
| FR-084 | Multi-factor enrolment and step-up for sending out, key export, import and wallet changes | 0.3 | ADR-0165 |
| FR-085 | Create wallets; several wallets: switch, rename, remove; at most five per family | 0.1 (several: 0.4) | ADR-0026, ADR-0166 |
| FR-086 | Import a wallet by private key on an isolated page, through Privy, per family once proven | 0.4 | ADR-0166 |
| FR-087 | Export a private key through Privy's flow | 0.4 | ADR-0026, ADR-0165 |
| FR-088 | Receive: address, QR code, arrivals shown | 0.3 | ADR-0098 |
| FR-089 | Send to any address in the token chain's format | 0.4 | ADR-0165, ADR-0111, ADR-0166 |
| FR-090 | Transfer between my own wallets, distribute from one to my others, consolidate small balances into one asset, within a family | 0.4 | ADR-0111, ADR-0166 |
| FR-091 | Bridge between chains | 1.0 | ADR-0107, ADR-0113 |
| FR-092 | Settings in five sections: Trading (slippage, swap slippage, maximum swap loss, price impact limit, time limit, abort on tick drift), Liquidity (default zap amount and range, balance my deposit, withdraw as, exit asset, hold to zap, after a zap), Gas (speed, maximum gas, gas reserve, wrap automatically), Alerts, Network (chain, block explorer, display currency, theme) | 0.4 | ADR-0129, ADR-0189 |
| FR-093 | Display currency other than USD | 0.3 | ADR-0164 |
| FR-094 | My own RPC endpoint, only to broadcast my own transactions | 1.1 | ADR-0182 |
| FR-095 | See and export my personal data, withdraw analytics consent, and ask for erasure | 1.0 | ADR-0079, ADR-0080, ADR-0052, ADR-0183 |
| FR-096 | Command palette and keyboard shortcuts | 1.3 | ADR-0125 |
| FR-097 | Personal API keys to read my own data; team accounts with roles | 1.3–1.5 | ADR-0083 |

## Notifications and sharing

| ID | Requirement | M | Decided by |
| --- | --- | --- | --- |
| FR-100 | Position alerts: out of range, back in range, near the edge, fees ready, value or result moved, changed or closed elsewhere | 0.5 | ADR-0180, ADR-0136 |
| FR-101 | Price alerts (a level, a move in a window) and pool alerts (fee APR, TVL, volume or liquidity jump; a new pool for a followed token) | 0.5 | ADR-0180, ADR-0136 |
| FR-102 | Token, transaction, account and data alerts: risk or tier or peg change; confirmed, failed or unknown outcome; funds in or out, new login, key export; a stale chain or source | 0.5 | ADR-0113, ADR-0136 |
| FR-103 | Alert controls (threshold, cooldown, quiet hours, mute), a periodic digest, and an in-app inbox; alerts created on the web and in the telegram app, delivered in the app and on Telegram | 0.5 | ADR-0136, ADR-0149 |
| FR-104 | Share cards as images: position, period, portfolio, calendar | 0.5 | ADR-0140, ADR-0183 |
| FR-105 | Animated replay cards of a position, drawn in the browser from its own data, with the user's referral code | 0.5 | ADR-0163 |
| FR-106 | The telegram app: start, positions, wallet, settings, result, web, sessions, alerts, help | 0.5 | ADR-0149 |
| FR-107 | A Telegram Mini App | 1.5 | — |

## Growth and administration

| ID | Requirement | M | Decided by |
| --- | --- | --- | --- |
| FR-110 | Access gate: invitations, allowlist and bans through the admin API | 1.0 | ADR-0068, ADR-0173, ADR-0205 |
| FR-111 | Referral code (also the handle), attaching a referrer, a referred user's discount, referral credit and its claim | 1.0 | ADR-0143, ADR-0144, ADR-0187, ADR-0188 |
| FR-112 | Reward tiers with their fee benefits and cashback, and claims of cashback | 1.0 | ADR-0143, ADR-0144, ADR-0183, ADR-0187, ADR-0188 |
| FR-113 | Points, quests and a pseudonymous leaderboard with an opt-out | 1.0 | ADR-0143 *(after legal advice)* |
| FR-114 | Terms, risk notice, privacy policy and help | 1.0 | ADR-0079 |
| FR-115 | Maintainers manage fee settings, exemptions, claims and token lists through the admin API | 1.0 | ADR-0144, ADR-0173, ADR-0205 |
| FR-116 | Agents: a linked agent with a mandate, an agent toolkit, a hosted agent | 1.4 | ADR-0083 |

## Copy trading

| ID | Requirement | M | Decided by |
| --- | --- | --- | --- |
| FR-117 | Publish my trading record on purpose, from wallets I choose and sign with; a ranking of published traders by realized result, return, win rate and drawdown over 7, 30 and 90 days, all time and since listed; follow a trader | 1.2 | ADR-0176 *(after legal advice)* |
| FR-118 | Copy a trader into one of my wallets, confirming each copy or through the automation signer, sized by ratio or a fixed amount under caps, with filters and a price-move limit; every copy or skip shown with its reason; stop at any time | 1.2 | ADR-0176, ADR-0167 *(after legal advice)* |

## System and status

| ID | Requirement | M | Decided by |
| --- | --- | --- | --- |
| FR-120 | All seven chains read; Solana with Meteora follows the Robinhood slice | 0.2 | ADR-0084, ADR-0182, ADR-0119 |
| FR-121 | Every value shows its state: exact, stale with its age, unavailable with its reason, disputed (beyond 0.5%) with both values, provisional until its block is sealed | 0.1 | ADR-0024, ADR-0132, ADR-0177, ADR-0185 |
| FR-122 | A status panel: head lag and source health per chain, gas in USD | 0.2 | ADR-0089, ADR-0094 |
| FR-123 | Links to explorers, protocols and launchpads, several explorers per chain, only where the link pattern was checked | 0.1 | — *(configuration)* |
| FR-124 | More protocols beyond Uniswap, as ADR-0099 lists them | 1.0 | ADR-0099, ADR-0118 |
| FR-125 | A security contact at `/.well-known/security.txt` | 1.0 | ADR-0156 |
| FR-128 | Access from sanctioned jurisdictions is refused, and sanctioned addresses cannot be linked, imported or paid | 1.0 | ADR-0168 |
| FR-127 | The main menu is Discover, Positions, Portfolio and Rewards, as on the landing site | 0.1 | ADR-0123 |
| FR-126 | No demo mode with simulated data is built | dropped | ADR-0024 |
