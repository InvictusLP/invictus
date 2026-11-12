# Run INVICTUS on Kubernetes

One chart, `infra/helm/invictus`, runs the api, the web, the worker groups and one indexer Deployment per chain. The
first target is a single k3s node of 8 vCPU / 32 GB; a managed cluster later changes values, not the chart. Compose stays
the local development runtime. The chart holds no store: Postgres and both Redis instances are reached through the URLs
in each service's Secret.

## What a release needs

- A namespace with these Secrets, created outside the chart (no value is in any values file). Each key is a file under
  `/run/secrets`, and the image's entrypoint turns it into its upper-cased variable:

  | Secret | Keys |
  | --- | --- |
  | `invictus-api` | `database_url`, `redis_url`, `service_token`, `turnstile_secret`, `privy_app_secret`, `sentry_dsn` |
  | `invictus-worker-queue` | `database_url`, `queue_redis_url` |
  | `invictus-worker-loops` | `database_url`, `queue_redis_url`, `cache_redis_url` |
  | `invictus-worker-history` | the loops' keys and `codex_api_key` (empty leaves provider history off) |
  | `invictus-indexer` | `database_url`, `cache_redis_url` |
  | `invictus-indexer-rpc-<chain>` | `RPC_<CHAIN>_<TIER>` for each configured endpoint of that chain |

- The digests CI printed for the four images, and the web's origin.

## Install or upgrade

```sh
helm upgrade --install invictus infra/helm/invictus -n invictus -f infra/helm/invictus/values-production.yaml \
  --set components.api.digest=sha256:… --set components.web.digest=sha256:… \
  --set components.worker.digest=sha256:… --set components.indexer.digest=sha256:… \
  --set api.env.WEB_ORIGIN=https://…
```

Apply the database migrations first, as for Compose. A rollback is `helm rollback`, which does not undo a migration.

## Choices a reader can change

- Every pod is non-root with a read-only root filesystem, no capabilities, the runtime default seccomp profile and no
  service account token. Probes call `/livez` and `/readyz` on the private port 8081 (the web's own port 3000).
- The api scales on CPU between 2 and 4 replicas. A worker group or an indexer chain may run any replica count: a leased
  loop and a chain's lease admit one holder and the others wait. The default is one replica, since on one node a restart
  is as fast as a standby taking over; a Pod disruption budget exists only where replicas exceed one.
- An indexer chain is one Deployment (`indexer.chains`). To run one release per chain instead, install the chart once per
  chain with a one-entry list.
- `API_TRUST_PROXY` must be the exact address the ingress controller's pods connect from. Empty trusts none, so the
  api's rate limit then sees the proxy for every caller.
- Requests and limits are ceilings taken from the Compose limits of the same host, not measurements.

## Check the chart

`pnpm run check:helm` renders each environment's values with stand-in digests, then runs `helm lint --strict`,
`kubeconform -strict` and `kube-linter`. No cluster is used.

## Migrations and network policy

A pre-install and pre-upgrade Job (`<release>-migrations`) runs `packages/db/src/migrate.ts latest` from the api
image as the migrator role; its Secret `invictus-migrator` holds `database_url`. A failed Job stops the release before
any app rolls (`backoffLimit: 0`, 10 minute deadline).

Every pod is denied all traffic, then each component is allowed DNS, the stores it uses (the Compose network split:
api db and cache; queue workers db and queue; loop and history workers also cache; indexers db and cache; web none)
and port 443 to public addresses. Set `networkPolicy.stores.<db|queue|cache>.cidr` to each store's address; the
edge proxy's namespace is `networkPolicy.edge`. The console is not in this chart, so nothing here exposes it.
