# Queue backlog

**Alert:** QueueBacklog: the oldest job of a kind has waited more than 5 minutes for 10 minutes (provisional threshold).

## Check

1. Which kind: the `kind` label; compare depth with the age.
2. Are workers running and taking jobs.
3. Are jobs failing and retrying: look at the failed set for that kind.

## Act

- Workers down: restart them.
- A poison job: fix its cause, then retry or discard it with its record.
- Sustained load: add worker concurrency within the provider budgets.
