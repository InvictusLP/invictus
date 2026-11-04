# Read latency p99

**Alert:** ReadLatencyP99: the p99 of GET requests stays above 500 ms for 10 minutes.

## Check

1. Compare the slow traces' spans: database, cache or an upstream call.
2. Check the cache hit ratio and the event-loop delay.
3. Check the pg pool: connections in use and clients waiting.

## Act

- Cold cache: wait for it to warm, or rebuild it from Postgres.
- Pool exhausted: find the holder of the connections.
- A slow query: add the index its read path needs.
