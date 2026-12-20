# Sequence numbers and concurrent transaction submission

A transaction's sequence number must be exactly one greater than the sequence
number stored in its source account entry when the transaction is applied,
unless sequence-number preconditions are set. The network also lets an account
be the source account of only one transaction per ledger. Both rules come from
Stellar's transaction-validity documentation — see
[Operations and Transactions](https://developers.stellar.org/docs/learn/fundamentals/transactions)
("Sequence number" and "Source account" under transaction validity).

When you build N transactions concurrently, every build reads the same current
sequence number for that account, so the envelopes collide: at most one lands
per ledger and the rest bounce with a bad-sequence error (`txBAD_SEQ`, also
written `txBadSeq` in Stellar SDK result strings). Retrying the same envelope
does not help — the envelope carries the stale sequence number. You have to
re-fetch the account's current sequence and rebuild.

The `TransactionBatcher` handles concurrency and retry plumbing, but it cannot
fix sequence collisions for you: that depends on how you manage accounts. The
two practical strategies are below.

---

## Strategy A — `maxConcurrency: 1`

Serialise all tasks that share one source account by setting `maxConcurrency`
to `1`. Each task completes (and its transaction is confirmed or rejected) before
the next one starts, so sequence numbers advance one at a time with no collisions.

```typescript
const batcher = new TransactionBatcher({
  maxConcurrency: 1,   // one in-flight transaction at a time per account
  batchSize: 50,
  retryInterval: 1000,
  maxRetries: 3,
});
```

**Trade-offs:**
- Simplest approach — no extra accounts or coordination logic needed.
- Throughput is capped by the one-transaction-per-ledger rule for a single
  source account, so a serialised run lands at most one transaction per ledger
  (~5 s per ledger on the public network at the time of writing).
- Suitable for small batches or workloads where latency is not a bottleneck.

---

## Strategy B — channel accounts

Create a separate funded Stellar account for each concurrent slot. Each channel
account has its own independent sequence counter, so N slots can run N
transactions concurrently without sequence collisions. Each task is paired with
exactly one channel; that channel's sequence is advanced only by its own task.

For background on channel accounts see the [Stellar Encyclopedia — Channel Accounts](https://developers.stellar.org/docs/learn/encyclopedia/transactions-specialized/channel-accounts).

The pattern:

1. Fund N channel accounts (funded once; reused across runs).
2. Each task builds its transaction using its assigned channel as the source
   account (or as a fee-bump source), signs it, and submits it.
3. Set `maxConcurrency` to N (the pool size) so the batcher can run all channels
   in parallel.

```typescript
const channels = [
  { publicKey: 'GABC...', secretKey: 'SABC...' },
  { publicKey: 'GDEF...', secretKey: 'SDEF...' },
  { publicKey: 'GHIJ...', secretKey: 'SHIJ...' },
];

const batcher = new TransactionBatcher({
  maxConcurrency: channels.length,  // one slot per channel account
  batchSize: channels.length,
  retryInterval: 1000,
  maxRetries: 3,
});

const tasks = payloads.map((payload, i) => {
  const channel = channels[i % channels.length];
  return async () => {
    const tx = await buildTransaction(channel, payload);
    return submitTransaction(tx);
  };
});

const { fulfilled, rejected } = await batcher.submitWithResults(tasks);
```

See [`examples/transaction-batcher-channel-accounts.ts`](../examples/transaction-batcher-channel-accounts.ts)
for a complete stand-in example.

**Trade-offs:**
- Throughput scales with channel count — N channels process N transactions
  per round-trip.
- Requires funding and managing N additional accounts. Each channel is an
  ordinary account that must hold the network minimum balance plus enough XLM
  to pay the fees of the transactions it sends; Stellar's channel-accounts
  guide recommends topping channels up before they run low.
- Each channel account should be dedicated to one batcher run at a time; two
  concurrent runs sharing the same channel account will collide on sequence
  numbers just like a single account would.
- On retry, the failed task re-runs with the same channel — sequence management
  within the retry is the task's responsibility (re-fetch the current sequence
  before rebuilding the transaction).

---

## Which to choose

| Situation | Recommended strategy |
|-----------|----------------------|
| Small batch (< ~20 transactions), simplicity matters | A — `maxConcurrency: 1` |
| High throughput or latency-sensitive workload | B — channel accounts |
| You already manage multiple funded accounts | B — channel accounts |
| You want to avoid the operational overhead of extra accounts | A — `maxConcurrency: 1` |
