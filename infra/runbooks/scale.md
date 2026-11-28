# Scale a service on the host

Compose on one host stays the runtime. A service has a ceiling (`mem_limit`, `cpus`, `pids_limit` in
`infra/compose/production.yaml`) and one replica.

## Raise a limit

Change the value in `production.yaml` through a pull request and deploy. `pnpm run check:compose` holds that every
service keeps its three limits and that staging's stay at or under production's. The memory limit is the hard cap: a
service over it is killed and restarted.

## Add replicas of a stateless service

Replicas are safe, by what the code does, for `worker-queue` (a job runs once under its id and writes the same rows
again), `worker-loops` (a lease row admits one holder per chain, provider and level; another replica waits), `worker-history`
(the same job rule) and `indexer` (one lease per chain, the others stand by, which is the failover). Do not scale
Postgres or the Redis stores this way.

`sh tooling/scripts/production-up.sh --scale worker-history=2` starts two. A later deploy starts one again unless it is
given the same `--scale`; the deploy script does not pass it on, so repeat the scaling after it. The api behind the edge
proxy needs the proxy to balance across its replicas; that is not part of this repository yet.

## Measure first

Scale on a measured number (queue backlog, head lag, p99 read latency: the alerts in `infra/observability/alerts.yaml`),
not on a guess.
