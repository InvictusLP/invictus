# Event-loop delay

**Alert:** EventLoopDelayP99: the p99 event-loop delay of a process stays above 100 ms for 10 minutes (a ticket).

## Check

1. Which service: the alert names it. The API sheds load at 300 ms (`api.shed.maxEventLoopDelayMs`), so a 503 with
   `Retry-After` on the public reads is the same cause seen from outside.
2. Garbage collection and heap: the `v8js.gc.duration` and `v8js.memory.heap.used` series of that service.
3. A synchronous hot spot: the slowest traces' spans with no child span are time on the loop itself.

## Act

- A spike with one slow trace: find the request and bound its work.
- A steady lag under load: measure before tuning; the budget table in `infra/runbooks/measure.md` names the first number.
