# Secrets inventory

Names only, never values (ADR-0038). Each secret has one owner and is rotated at least every 90 days and whenever a
holder leaves or a leak is suspected. **Last rotated** is filled when the secret is created.

| Secret | Used by | Owner | Last rotated |
| --- | --- | --- | --- |
| Privy app secret and JWT verification key | api | owner | — |
| dRPC, Alchemy, Helius, Triton API keys | indexer, worker, api | owner | — |
| Etherscan v2 key | development only (ABI fetches, ADR-0100) | owner | — |
| Provider API keys (market data, security, routing, bridging) | worker, api | owner | — |
| Cloudflare Turnstile secret | api | owner | — |
| Telegram bot token and the telegram app's service credential | telegram, api | owner | — |
| Field encryption key (AES-256-GCM) | api, worker | owner | — |
| Postgres role passwords, one per component | each role | owner | — |
| Redis passwords, queue and cache | each role | owner | — |
| Registry credentials | deploy workflow, server | owner | — |
| Deploy SSH key and Tailscale auth key | deploy workflow | owner | — |
| pgBackRest encryption key and Backblaze keys | backups | owner | — |
| OpenTofu state passphrase; Cloudflare, DigitalOcean and Backblaze API tokens | infrastructure (ADR-0063) | owner | — |
| Grafana Cloud and Sentry tokens | observability | owner | — |
| Webhook signing secrets | api | owner | — |
