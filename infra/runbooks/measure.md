# Measure before tuning

Performance work starts from a number. These signals say where the time goes; nothing is tuned until one of them points.

## Signals

| Signal | Where | Names |
| --- | --- | --- |
| Time to answer, per operation and cache outcome | API | `invictus.api.operation.duration` (ms), attributes `operation` and `cache` (`hit`, `miss`, `revalidated`, `none`) |
| Database connections in use and waiting | API | `invictus.pg.pool.in_use`, `invictus.pg.pool.waiting` |
| Event-loop delay percentiles | every Node app | `nodejs.eventloop.delay.p50`, `.p90`, `.p99` (the runtime instrumentation) |

The metric names are as the OpenTelemetry instruments declare them; the Collector's Prometheus mapping may add unit
suffixes, so read the exact series on the staging stack before an alert depends on one.

## Budget

| Read | p99 | Waiting |
| --- | --- | --- |
| A public read answered from the cache (`cache=hit`) | under 100 ms | |
| A public read that built its answer (`cache=miss`) | under 500 ms | |
| Clients waiting for a database connection | | zero |

The first number to beat is the p99 of `cache=miss` on the slowest operation: it is the one a user waits for and the one
no cache hides.

## Where the database spends its time

With `pg_stat_statements` loaded, the statements that cost the most in total:

```sql
SELECT calls, round(total_exec_time::numeric) AS total_ms,
  round(mean_exec_time::numeric, 2) AS mean_ms, left(query, 120) AS query
FROM pg_stat_statements ORDER BY total_exec_time DESC LIMIT 20;
```

Enabling `pg_stat_statements` and `auto_explain` in the Postgres service is a change to its image and its settings,
and is done with the staging run that confirms it starts; until then this query has nothing to read.
