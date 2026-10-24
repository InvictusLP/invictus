# Personal data inventory

Every personal field INVICTUS holds, with its purpose, legal basis and retention (ADR-0079). Adding a field is a pull
request that adds its row first. "Kept" means kept while the account exists and after it closes (ADR-0025), until the
user's erasure request (ADR-0080).

| Data | Purpose | Legal basis | Where | Retention | Read by |
| --- | --- | --- | --- | --- | --- |
| Privy account id | Identify the account | Contract | Postgres, Privy | Kept | api |
| Linked Google subject id | Sign-in | Contract | Privy; its id in Postgres | Kept | api |
| Telegram user id and chat id | Sign-in, deliveries | Contract | Postgres, chat id encrypted (ADR-0041) | Kept | api, telegram app |
| Wallet addresses | Positions, operations, portfolio | Contract | Postgres | Kept | api, worker, indexer |
| Operations, ledger, fees, claims | The service and its records | Contract; legal claims | Postgres | Kept | api, worker |
| Settings, alerts, inbox | The service | Contract | Postgres | Kept | api, worker |
| Referral code (handle), referrals, points | Rewards | Contract | Postgres | Kept | api |
| Leaderboard pseudonymous id | Public ranking, with opt-out | Legitimate interest, after legal advice (ADR-0143) | Postgres | Kept | public |
| Session activity | Idle expiry, session list | Contract; security | Postgres | 90 days, as security logs (ADR-0079) | api |
| IP addresses in security logs and audit | Security | Legitimate interest | Logs; audit side table | 90 days | maintainers |
| Audit log rows (account UUID only) | Accountability | Legitimate interest; legal claims | Postgres | Two years | maintainers |
| Consent records | Proof of analytics consent | Legal obligation | Postgres | Kept | api |
| Sanctions screening matches (address, list entry) | Sanctions compliance (ADR-0168) | Legal obligation | Audit log | Two years | maintainers |
| Automation consents (rule, policy, text version) | Proof of what the user allowed (ADR-0167) | Contract | Postgres | Kept | api |
| Product analytics | Product use, no personal data | Consent | PostHog Cloud EU | PostHog's retention | maintainers |
| Error reports | Fixing errors, no personal data | Legitimate interest | Sentry | Sentry's retention | maintainers |

## Processors

Privy, Cloudflare, DigitalOcean, Backblaze, Sentry, Grafana Cloud, PostHog, and RPC and data providers that see
wallet addresses in requests. Each needs a data processing agreement and standard contractual clauses for transfers
out of Indonesia and the EU before launch (ADR-0079).
