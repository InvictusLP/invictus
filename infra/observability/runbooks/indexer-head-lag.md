# Indexer head lag

**Alert:** IndexerHeadLag: a chain's indexer is more than 60 s behind its head for 5 minutes (provisional threshold).

## Check

1. Which chain: the `chain` label.
2. Is the RPC provider answering: the provider order and its health in the console.
3. Is the indexer running and holding its lease.

## Act

- Provider down: fail over to the next provider in the order.
- Indexer stopped: restart it; it resumes from its checkpoint.
- A reorg in progress: lag clears once the rollback finishes.
