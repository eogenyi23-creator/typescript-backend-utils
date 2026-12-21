# typescript-backend-utils

> TypeScript building blocks for Stellar/Soroban backend development: contract state cache, RPC rate limiter, transaction batcher, Horizon event handler, and WASM upload pipeline.

[![CI](https://github.com/eogenyi23-creator/typescript-backend-utils/actions/workflows/ci.yml/badge.svg)](https://github.com/eogenyi23-creator/typescript-backend-utils/actions/workflows/ci.yml) [![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://github.com/eogenyi23-creator/typescript-backend-utils/blob/main/LICENSE) [![Stellar](https://img.shields.io/badge/Stellar-Soroban-blue)](https://developers.stellar.org/docs/smart-contracts)

## Names

- **GitHub repository:** `typescript-backend-utils` (the repo name is kept to avoid breaking existing URLs)
- **npm package:** `soroban-ts-sdk` — not yet confirmed as published on npm (checked 2026-11-27: `npm view soroban-ts-sdk` returned 404)
- **TypeScript import:** `import { ... } from 'soroban-ts-sdk'`

## Why this exists

Every backend talking to Stellar/Soroban eventually hits the same five problems, usually in this order:

1. Your RPC node starts rate-limiting you because you're calling `getContractData` on a loop.
2. You add a cache, and now you have stale-data bugs.
3. You need to submit a batch of transactions and some inevitably fail, so you write retry logic — badly, under deadline pressure.
4. You wire up a Horizon event stream and get bitten by a duplicate event on reconnect.
5. You deploy a contract and realize you never actually verified the WASM you're uploading matches what you built.

Most teams solve each of these individually, inside their own app — which means the retry logic, the cache invalidation, and the idempotency checks are all under-tested and never looked at again. This package pulls those five problems out into small, independently-tested modules, so you can pick the ones you need instead of writing your own version of each.

**This is a toolkit, not a framework.** Each module works standalone. Import what you need.

## What is typescript-backend-utils?

Building on Stellar means wiring together RPC calls, Soroban contract reads, Horizon event streams, and WASM deployments. The plumbing is repetitive — this SDK packages it into tested TypeScript modules so you can focus on your contract logic.

| Module | Description |
| --- | --- |
| [`contractCache`](https://github.com/eogenyi23-creator/typescript-backend-utils/blob/main/src/contractCache.ts) | Two-tier LRU + Redis cache for Soroban contract state reads |
| [`rpcRateLimiter`](https://github.com/eogenyi23-creator/typescript-backend-utils/blob/main/src/rpcRateLimiter.ts) | Token-bucket rate limiter for Stellar RPC / Horizon API calls |
| [`transactionBatcher`](https://github.com/eogenyi23-creator/typescript-backend-utils/blob/main/src/transactionBatcher.ts) | Concurrent Soroban transaction submission with exponential backoff |
| [`horizonEventHandler`](https://github.com/eogenyi23-creator/typescript-backend-utils/blob/main/src/horizonEventHandler.ts) | HMAC-verified handler for relay-delivered Horizon event callbacks |
| [`wasmPipeline`](https://github.com/eogenyi23-creator/typescript-backend-utils/blob/main/src/wasmPipeline.ts) | Streaming WASM validation and hash pipeline for Soroban contract uploads |

Every configuration option for all modules — with its type, default value, and trade-off — is listed in **[`docs/configuration.md`](docs/configuration.md)**.

## Verified against Stellar testnet

On 2026-11-27 the full testnet harness (`npm run testnet` with Redis on
localhost, after `npm run testnet:preflight`) was run end to end on `main`
(merge commit of PR #33): **18 checks, 18 passed, 0 failed, 0 skipped**.

- Deployed contract (this repo's `kv-test` fixture):
  `CBKCMVFQZE7X6QA4VKAWE3IKBYUJBEBTTSGZY7BWQG3WFW52JC5UMZLQ`
  — [contract explorer](https://stellar.expert/explorer/testnet/contract/CBKCMVFQZE7X6QA4VKAWE3IKBYUJBEBTTSGZY7BWQG3WFW52JC5UMZLQ)
- WASM hash (from the real upload):
  `cf46518c3c6cc678788e52340431638a21d56c1c42822dc2643f1af0e4f10391`
- Re-confirmed transactions (SUCCESS via `getTransaction`):
  [`17c8939d…31f29`](https://stellar.expert/explorer/testnet/tx/17c8939d8f1d29755692d225ac2fe3f97386260105625fe67864b22386831f29)
  and
  [`8a6b1743…b95f`](https://stellar.expert/explorer/testnet/tx/8a6b1743625d622cb681628eafe1239c4ad7b0f4515b3dbe6d656dba8f0fb95f)

**What ran where:**

- **Against the testnet** (through the deployed contract): the WasmPipeline
  upload-hash check (A), the ContractCache checks (B) and the
  TransactionBatcher checks (C).
- **Against a local Redis** (not Stellar's own RPC limits): the RpcRateLimiter
  checks (D) against a real local Redis 7.0.15.
- **Locally over HTTP only** (no testnet, no relay): the HorizonEventHandler
  checks (E).

**Limits of this run:** mainnet; load or long-running behaviour; Stellar's
real RPC rate-limit enforcement; Horizon streaming (SSE) and any real relay
service; contract TTL expiry; Redis Cluster; `@stellar/stellar-sdk` versions
other than the tested 13.1.0. Transactions in the batcher check were sent
through the `stellar` CLI (the batcher's concurrency, retry and
failure-isolation logic ran; transaction building is the CLI's). The test
contract is a minimal fixture. No security audit. Full details in
[`docs/testnet-run.md`](docs/testnet-run.md).

**Reproduce:**

```bash
npm run testnet:preflight
REDIS_URL=redis://localhost:6379 npm run testnet
```

Prerequisites (stellar CLI, Rust/wasm target, Redis) are listed in
[`docs/testnet.md`](docs/testnet.md).

## Installation

The package `soroban-ts-sdk` is **not confirmed as published** on the npm registry (checked 2026-11-27: `npm view soroban-ts-sdk` returns 404). Install directly from GitHub:

```bash
npm install github:eogenyi23-creator/typescript-backend-utils
```

If the package is published to npm in the future, the install command will be:

```bash
# once published:
# npm install soroban-ts-sdk
```

**Peer dependencies** (install separately based on what you use):

```bash
npm install @stellar/stellar-sdk ioredis
```

**SDK version:** tested with `@stellar/stellar-sdk@13.1.0`. The declared peer dependency range is `>=12.0.0`; older and newer versions are untested.

**Node.js:** tested on Node 20.x and 22.x (the CI matrix). Node 20+ is required; other versions are untested.

## Quick Start

### Contract State Cache

Avoid hammering your RPC node with repeated `getContractData` calls on the same key.
`getOrFetch` takes a `{ contractId, storageKey }` object and a fetch callback that
returns a `SorobanEntryResult` with the `liveUntilLedgerSeq` and `durability` fields
from the RPC response:

The in-memory tier is a least-recently-used cache with one documented touch
rule: `get()`, `has()` and `set()` all count as a use and refresh an entry's
recency, so probing a key with `has()` protects it from eviction exactly like
reading it. `LRUCache.peek()` is the one read that does not refresh recency,
for inspection that must not influence eviction order.

**Supported value types:** `set()` accepts any value that can survive a tagged
JSON round-trip. The serialiser handles `BigInt` (tagged `{"$bigint":"…"}`),
`Uint8Array`/`Buffer` (tagged `{"$uint8array":"…"}`), `Date` (tagged
`{"$date":"…"}`), and all JSON primitives, plain objects, and arrays containing
them. Functions, class instances, symbols, and circular references are not
supported — `set()` throws a `TypeError` naming the cache key so the caller
knows the entry was not stored. Old Redis entries written as plain JSON before
this serialiser was introduced are still readable.

**Key prefix:** `ContractCacheConfig.keyPrefix` (default `"soroban:"`) namespaces every Redis key so multiple services sharing one Redis instance do not collide. Two caches with different prefixes are fully isolated — `get`, `set`, `delete`, and `invalidateContract` all use the configured prefix.

**Contract invalidation:** `cache.invalidateContract(contractId)` removes every cached entry for a contract from both L1 and Redis. Use it after a contract upgrade or state migration. L1 is always cleared; Redis is scanned with SCAN/MATCH in pages of `scanCount` (default 100) and unlinked with UNLINK. Redis failures are tolerated — L1 is still cleared. Returns the total entries removed (L1 count + Redis count).

> **Redis Cluster:** `invalidateContract()` uses `SCAN` on a single node and is not supported in Redis Cluster deployments, where keys are sharded across nodes.

<!-- example: contract-cache -->
```typescript
import { ContractCache } from 'soroban-ts-sdk';
import type { ArchivedEntryResult, CacheEntry, NotFoundResult } from 'soroban-ts-sdk';
import { rpc } from '@stellar/stellar-sdk';

const server = new rpc.Server('https://soroban-testnet.stellar.org');
const cache = new ContractCache({ maxSize: 500 });

const contractId = 'CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM';
const userAddress = 'GAAZI4TCR3TY5OJHCTJC2A4QSY6CJWJH5IAJTGKIN2ER7LBNVKOCCWN';

const balance = await cache.getOrFetch(
  { contractId, storageKey: `balance:${userAddress}` },
  async () => {
    const latestLedger = await server.getLatestLedger();
    return {
      value: { amount: 0 },
      liveUntilLedgerSeq: latestLedger.sequence + 100,
      durability: 'persistent' as const,
      fetchedAtLedger: latestLedger.sequence,
    };
  }
);

void balance;
```

#### Cache observability

`ContractCacheConfig.onCacheEvent` is an optional synchronous hook for cache hits, misses,
fetches, archived results, and swallowed Redis/tracker errors. Every event includes the
encoded cache key; error events also include the original error. Exceptions thrown by the
observer are swallowed so instrumentation cannot change cache behaviour.

<!-- example: contract-cache-observability -->
```typescript
import { ContractCache } from 'soroban-ts-sdk';

const cache = new ContractCache({
  onCacheEvent(event) {
    if (event.type === 'redis-error' || event.type === 'tracker-error') {
      console.warn('Contract cache dependency error', event.type, event.key, event.error);
      return;
    }
    console.debug('Contract cache event', event.type, event.key);
  },
});

void cache;
```

#### Return shapes from `get()` and `getOrFetch()`

`get()` returns `CacheEntry<T> | ArchivedEntryResult | NotFoundResult | undefined`:

| Shape | When |
|-------|------|
| `CacheEntry<T>` — `{ entryArchived: false, value, liveUntilLedgerSeq, durability }` | Entry is live in cache |
| `ArchivedEntryResult` — `{ entryArchived: true, liveUntilLedgerSeq, durability: "persistent", contractId, storageKey }` | Persistent entry has expired on-chain; submit `RestoreFootprintOperation` before refetching |
| `NotFoundResult` — `{ entryArchived: false, notFound: true }` | A not-found marker is cached (`notFoundTtlSeconds > 0`) |
| `undefined` | Cache miss (no entry in L1 or Redis) |

`getOrFetch()` returns `CacheResult<T> = CacheEntry<T> | ArchivedEntryResult | NotFoundResult` — the same union without the `undefined` miss branch, because a miss triggers `fetch()`.

Discriminate the result with `entryArchived` and `notFound`:

```typescript
const result = await cache.get<MyValue>({ contractId, storageKey });
if (result === undefined) {
  // cache miss
} else if (result.entryArchived) {
  // persistent entry archived — need RestoreFootprintOperation
  console.log('expired at ledger', result.liveUntilLedgerSeq);
} else if ('notFound' in result) {
  // cached not-found marker
} else {
  // live entry
  console.log(result.value, result.liveUntilLedgerSeq, result.durability);
}
```

### RPC Rate Limiter

Respect Stellar RPC and Horizon rate limits without dropping requests.
Rejected requests get a 429 with both the standard `Retry-After` header and the
`X-RateLimit-Retry-After` variant carrying the same whole-seconds value, so
HTTP clients, proxies, and SDKs that only read the standard header back off
correctly. `RpcRateLimiter.create` takes the endpoint name, a Redis client, a
tier string (`'public'` or `'authenticated'`), and an optional config override:

<!-- example: rpc-rate-limiter -->
```typescript
import { RpcRateLimiter } from 'soroban-ts-sdk';
import { Redis } from 'ioredis';

const redis = new Redis();
const limiter = RpcRateLimiter.create('soroban-rpc', redis, 'public', {
  maxTokens: 100,
  refillRate: 100 / 60,
  windowSeconds: 60,
});

// app.use('/rpc', limiter.middleware());
void limiter;

// Non-Express usage: job queues, gRPC handlers, WebSocket gates.
// check() shares the same bucket as middleware() for the same identifier.
async function handleJobQueueMessage(userId: string): Promise<void> {
  const result = await limiter.check(userId);
  if (!result.allowed) {
    console.warn(`Rate limited — retry in ${result.retryAfter}s`);
    return;
  }
  console.log(`Allowed — ${result.remaining} tokens remaining`);
}

void handleJobQueueMessage('user-abc');
```

**Framework adapters** are available for Hono and Fastify. Both call `limiter.check()` internally and share buckets with the Express middleware.

**How `maxTokens`, `refillRate`, and `windowSeconds` relate:** `maxTokens` is the burst capacity, `refillRate` is the steady-state throughput in tokens per second, and `windowSeconds` is the reporting window surfaced in the `X-RateLimit-Window` header. They are independent knobs: an empty bucket takes `maxTokens / refillRate` seconds to refill completely. The Redis bucket key is kept alive for `ceil(maxTokens / refillRate)` seconds of inactivity — never less than `windowSeconds` — so a client that drains its bucket comes back to a nearly empty bucket after key expiry instead of a fresh full one. In the example above (`maxTokens: 100`, `refillRate: 100 / 60`, `windowSeconds: 60`) a full refill takes exactly 60 s, matching the window; a config such as `maxTokens: 100, refillRate: 0.01, windowSeconds: 60` keeps the key for 10,000 s because that is how long the refill takes.

**Custom tiers:** pass any non-empty, header/key-safe string as the tier name along with a full `RpcRateLimiterConfig` to get an isolated bucket for that tier:

```typescript
const limiter = RpcRateLimiter.create('soroban-rpc', redis, 'service-to-service', {
  maxTokens: 1000,
  refillRate: 100 / 60,
  windowSeconds: 60,
});
```

Tier names must consist of letters, digits, `_`, `-`, `.`, or `/`. Empty strings and names with spaces, colons, or other special characters are rejected with a `TypeError` at construction time.

**Behind a reverse proxy:** set `trustedProxyHops` to the number of trusted proxies in front of your service (in `RpcRateLimiterOptions`). The limiter then resolves the client address from the `X-Forwarded-For` entry that many positions from the right of the list — with `trustedProxyHops: 1`, the entry your nearest proxy appended, which callers cannot forge because proxies append the address they saw to the right of whatever the client sent. If the list is shorter than the hop count, or the header is missing, the limiter falls back to `req.ip` / `req.socket.remoteAddress`. `trustProxy: true` without `trustedProxyHops` keeps the historical behaviour of using the leftmost (client-supplied) entry; that entry is spoofable, so the limiter logs a one-time `console.warn` recommending `trustedProxyHops`. Use plain `trustProxy` only when your proxy overwrites the entire `X-Forwarded-For` header.

Hono adapter (`src/adapters/hono.ts`):

<!-- example: hono-adapter -->
```typescript
import { RpcRateLimiter, honoRateLimiter } from 'soroban-ts-sdk';
import { Redis } from 'ioredis';

const redis = new Redis();
const limiter = RpcRateLimiter.create('soroban-rpc', redis, 'public');

// Mount as Hono middleware.
// `identify` is required — the client address varies by runtime (Node, Bun, Workers).
const middleware = honoRateLimiter(limiter, {
  identify: (c) => {
    // Cast to any since we have no Hono type dependency.
    // In practice: (c as HonoContext).req.header('x-forwarded-for') ?? c.env?.cf?.ip ?? 'unknown'
    return (c as unknown as { req: { header: (n: string) => string | undefined } }).req.header('x-forwarded-for') ?? 'unknown';
  },
});

// app.use('/rpc/*', middleware);
void middleware;
```

Fastify adapter (`src/adapters/fastify.ts`):

<!-- example: fastify-adapter -->
```typescript
import { RpcRateLimiter, fastifyRateLimiter } from 'soroban-ts-sdk';
import { Redis } from 'ioredis';

const redis = new Redis();
const limiter = RpcRateLimiter.create('soroban-rpc', redis, 'public');

// Use as a Fastify preHandler.
// Default identify uses request.ip (Fastify resolves this via its own trustProxy config).
const preHandler = fastifyRateLimiter(limiter);

// server.addHook('preHandler', preHandler);
void preHandler;

// With a custom identifier (e.g. authenticated user ID):
const preHandlerWithUser = fastifyRateLimiter(limiter, {
  identify: (req) => `user:${req.ip}`,
});

// server.get('/rpc', { preHandler: preHandlerWithUser }, async () => ({ ok: true }));
void preHandlerWithUser;
```

### Transaction Batcher

Submit multiple Soroban transactions concurrently with automatic retry.
Each task is a zero-argument async function. Use `submitWithResults` to get
typed `fulfilled` and `rejected` buckets.

`server.sendTransaction()` does not throw when the network refuses a
transaction — it resolves with a `status` field (`PENDING`, `TRY_AGAIN_LATER`,
`ERROR`, `DUPLICATE`). Pass the two optional callbacks to classify results:

- **`evaluate(result) => "success" | "retry" | "fail"`** — called after a task
  resolves. `"retry"` follows the same backoff path as a thrown error; `"fail"`
  rejects immediately with the result in `error.cause`. Default: always
  `"success"`.
- **`shouldRetry(error, attempt) => boolean`** — called after a task throws.
  Return `false` to reject immediately without consuming further attempts.
  Default: always retry.

`classifySendTransactionResponse` is a ready-made `evaluate` helper that maps
`PENDING`/`DUPLICATE` → `success`, `TRY_AGAIN_LATER` → `retry`, and `ERROR`
→ `fail`. Retry delays follow exponential backoff with jitter, and the delay —
jitter included — is capped at 30 s:

**Scheduling modes (`mode` config option).** The default `"batch"` mode
dispatches `batchSize` tasks and waits for the whole group to settle before
starting the next group, with `maxConcurrency` capping parallelism inside each
group. Because a group cannot advance until its slowest member finishes, free
slots sit idle whenever one task retries with a long backoff. `"pool"` mode
ignores `batchSize` and keeps up to `maxConcurrency` tasks running at all
times, starting the next task the moment any slot frees. Result order, abort
handling, status tracking, retry/backoff, and the end-of-run memory flush are
identical in both modes.

Timing illustration — 20 tasks, `maxConcurrency: 5`, one task taking 30 s and
the other nineteen 1 s each (virtual time, retry-free, approximations):

| | `"batch"` with `batchSize: 10` | `"pool"` |
|---|---|---|
| When the 6th task starts | after the whole first group settles (t ≈ 30 s) | as soon as a slot frees (t ≈ 1 s) |
| Slots idling while the slow task runs | 4 of 5, for ≈ 29 s | none beyond the slow task itself |
| Approximate total wall clock | ≈ 32 s (30 s first group + ≈ 2 s second group) | ≈ 30 s (bounded by the slow task) |

Choose `"batch"` when you want grouped dispatch as before; choose `"pool"`
when task durations or retry backoffs are uneven and idle slots cost more than
the simpler grouped loop.

<!-- example: transaction-batcher -->
```typescript
import { TransactionBatcher, classifySendTransactionResponse } from 'soroban-ts-sdk';
import type { rpc } from '@stellar/stellar-sdk';

const batcher = new TransactionBatcher<rpc.Api.SendTransactionResponse>({
  maxConcurrency: 5,
  batchSize: 10,
  retryInterval: 1000,
  maxRetries: 3,
  // Classify resolved sendTransaction responses: PENDING/DUPLICATE → success,
  // TRY_AGAIN_LATER → retry (follows the same backoff as a thrown error),
  // ERROR → fail (rejects immediately with the response in error.cause).
  evaluate: classifySendTransactionResponse,
  // Only retry fee errors; reject auth errors immediately.
  shouldRetry: (error, _attempt) => error.message.includes("txInsufficientFee"),
});

// Tasks that share one source account must not run concurrently: their
// sequence numbers collide and the network rejects the extras with txBAD_SEQ.
// Serialise such tasks with maxConcurrency: 1, or spread them across funded
// channel accounts — see docs/sequence-numbers.md and
// examples/transaction-batcher-channel-accounts.ts.

// Each task is a zero-argument async function that submits one transaction.
const tasks: Array<() => Promise<rpc.Api.SendTransactionResponse>> = [];

const { fulfilled, rejected } = await batcher.submitWithResults(tasks);

fulfilled.forEach((r) => {
  console.log('hash:', r.result.hash);
});
rejected.forEach((r) => {
  console.error('failed:', r.error.message);
});
```

Sequence numbers: transactions from one source account must carry consecutive sequence numbers, so running tasks for the same account concurrently will mostly fail with `txBadSeq`. See [`docs/sequence-numbers.md`](docs/sequence-numbers.md) for the two practical strategies and [`examples/transaction-batcher-channel-accounts.ts`](examples/transaction-batcher-channel-accounts.ts) for a channel-accounts example.

### Horizon Event Handler

Verify and deduplicate HMAC-signed HTTP callbacks that deliver Horizon event data.
The handler checks the `x-stellar-signature` header (HMAC-SHA256): the signature must be
exactly 64 hexadecimal characters, case-insensitive, with an optional `sha256=` prefix,
and is compared as decoded bytes with `crypto.timingSafeEqual`, so an uppercase encoding
of the correct digest verifies while any non-hex header — including one whose characters
are multi-byte — answers 401 instead of throwing. The handler rejects payloads
older than `maxAgeSeconds` (default 300 s), and deduplicates by event ID.
Horizon itself does not send webhooks; this handler is for use with a relay service
(that you operate or choose). Pass the optional `now` config option to inject a clock:
the replay window and the idempotency-store timestamps become pure functions of it,
which makes boundary tests (age exactly `maxAgeSeconds`, skew exactly −60 s)
deterministic. The default clock is `Date.now`.

For Express, use `expressHorizonHandler` from `src/adapters/express.ts`, which reads
the raw body from `req.body` (requires `express.raw({ type: '*/*' })`) and passes
unexpected errors to `next(err)`. For a plain Node `http` server, see
`examples/horizon-event-receiver.ts`:

The handler keeps no event buffer of its own: every accepted event goes straight
to `onEvent`, so a long-running service does not accumulate payloads in memory
until restart. Pass a `HorizonEventQueue` as the third argument to buffer events
instead. The queue is boundable with `maxLength` and an `overflow` mode:
`"reject"` answers 503 with `Retry-After: 1` when the queue is full and leaves
the event unseen so the relay can redeliver it, while `"drop-oldest"` discards
the oldest buffered event. Consuming the queue (via `dequeue()`) stays your
responsibility.

The default in-memory idempotency store (`HorizonIdempotencyStore`) automatically
purges entries older than `ttlSeconds` (default 300 s, matching the replay window)
so it no longer grows without bound under default use. Pass `maxEntries` to also
cap the total number of entries — the oldest is evicted when the store is full.
Both options are set via the `HorizonIdempotencyStoreOptions` constructor argument.

<!-- example: horizon-event-handler -->
```typescript
import { HorizonEventHandler, expressHorizonHandler } from 'soroban-ts-sdk';

const secret = process.env['HORIZON_WEBHOOK_SECRET'];
if (!secret) {
  throw new Error(
    'HORIZON_WEBHOOK_SECRET is not set. ' +
    'Generate a random secret of at least 32 bytes and set it as an environment variable.'
  );
}

const handler = HorizonEventHandler.create({
  secret,
  onEvent: async (event) => {
    if (event.type === 'payment') {
      console.log('processing payment:', event.id);
    }
  },
});

// Use expressHorizonHandler for Express — it reads the raw body from req.body
// (set by express.raw({ type: '*/*' })) and passes errors to next(err).
// app.use('/horizon/events', express.raw({ type: '*/*' }));
// app.post('/horizon/events', expressHorizonHandler(handler));
void handler;
```

### WASM Upload Pipeline

Hash, validate, and prepare a Soroban contract WASM before deploying. The manifest includes `wasmVersionValid`, `customSections`, `hasContractSpec`, `hasContractEnvMeta`, `hasContractMeta`, and `warnings` from the dependency-free WebAssembly section parser.

**`chunkSize`** must be a finite integer ≥ 4096 — passing fewer than `4096` bytes, `0`, negative, `NaN`, or a non-integer throws a `TypeError` naming `chunkSize`. Chunks below 4 KB would record one manifest entry (and one gzip call) per chunk, exploding memory use and manifest size on large WASM files.

**`writeManifest`** (default `true`) controls whether the manifest JSON file is written. Set to `false` to skip writing (useful in tests or when you only need the in-memory manifest). The returned `WasmManifest` has a `manifestPath` field set to the absolute path of the written file, or `undefined` when no file was written.

**`manifestName`** lets you specify a fixed filename for the manifest (default: `${fileName}.${Date.now()}.manifest.json`). Path separators (`/` and `\`) are rejected with a `TypeError`.

<!-- example: wasm-pipeline -->
```typescript
import { WasmPipeline } from 'soroban-ts-sdk';

const pipeline = new WasmPipeline({ sandboxDir: './contracts/target' });

const result = await pipeline.process('my_contract.wasm');
console.log('SHA-256:          ', result.sha256);
console.log('Size:             ', result.totalBytes, 'bytes');
console.log('Magic bytes OK:   ', result.wasmMagicValid);
console.log('Chunks cover file:', result.integrityVerified);

// wasmMagicValid is the field that tells you the file is WebAssembly;
// integrityVerified only confirms that the chunk byte ranges add up to the file size.
```

## Repository Structure

```
typescript-backend-utils/
├── src/                        # Published modules — standalone, no cross-imports
│   ├── contractCache.ts        # Soroban contract state LRU+Redis cache
│   ├── rpcRateLimiter.ts       # Token-bucket rate limiter for RPC/Horizon
│   ├── transactionBatcher.ts   # Concurrent transaction submission + retry
│   ├── horizonEventHandler.ts  # HMAC-verified Horizon event callback handler
│   ├── wasmPipeline.ts         # WASM streaming hash + validation pipeline
│   ├── adapters/
│   │   ├── express.ts          # Express (req, res, next) adapter for HorizonEventHandler
│   │   ├── fastify.ts         # Fastify preHandler adapter for RpcRateLimiter
│   │   └── hono.ts            # Hono middleware adapter for RpcRateLimiter
│   └── index.ts                # Barrel export (package entry point)
├── examples/                   # Runnable examples; README snippets must match these files
│   ├── contract-cache.ts
│   ├── rpc-rate-limiter.ts
│   ├── transaction-batcher.ts
│   ├── transaction-batcher-channel-accounts.ts  # Channel-account spread for concurrent submission
│   ├── horizon-event-handler.ts
│   ├── horizon-event-receiver.ts  # Complete Node http receiver example
│   ├── wasm-pipeline.ts
│   ├── hono-adapter.ts
│   └── fastify-adapter.ts
├── tests/                      # Jest suites; unit tests need no Redis
│   ├── contractCache.test.ts
│   ├── rpcRateLimiter.test.ts
│   ├── transactionBatcher.test.ts
│   ├── horizonEventHandler.test.ts
│   ├── wasmPipeline.test.ts
│   ├── packageIntegrity.test.ts # LICENSE file existence and content (issue #79)
│   ├── communityTemplates.test.ts  # CODE_OF_CONDUCT, issue/PR templates, and CONTRIBUTING links (issue #85)
│   ├── harnessHelpers.test.ts # Unit tests for the pure testnet-harness helpers
│   ├── adapters/
│   │   ├── express.test.ts
│   │   ├── expressHttpReceiver.test.ts  # Covers the Node http receiver example
│   │   ├── fastify.test.ts
│   │   └── hono.test.ts
│   └── integration/
│       └── redis.test.ts       # Requires REDIS_URL; skipped otherwise
├── scripts/                    # Doc-integrity checks run by CONTRIBUTING.md and CI
│   ├── check-readme-examples.mjs  # Verifies README snippets match examples/ files
│   └── check-claims.mjs        # Verifies claims-audit rows name real tests
├── testnet/                    # Live-network verification harness (npm run testnet)
│   ├── helpers.ts              # Pure harness helpers, unit-tested in tests/harnessHelpers.test.ts
│   ├── run.mjs                 # Harness entry point: deploys kv-test and runs checks A–E
│   └── contract/               # kv-test Soroban contract fixture (Rust source and cargo test snapshots)
├── docs/
│   ├── claims-audit.md         # Factual claims mapped to code and tests
│   ├── sequence-numbers.md     # Why concurrent submission from one account fails, and the two fixes
│   ├── testnet.md              # Harness prerequisites and usage
│   └── testnet-run.md          # Recorded output of the last full harness run
├── .github/
│   ├── ISSUE_TEMPLATE/
│   │   ├── bug_report.md       # Evidence-driven bug report template
│   │   ├── config.yml          # Disables blank issues; links private security advisories
│   │   └── feature_request.md  # Evidence-driven feature request template
│   ├── PULL_REQUEST_TEMPLATE.md  # PR checklist (CONTRIBUTING checks, tests, claims-audit, CHANGELOG)
│   └── workflows/
│       ├── ci.yml              # Build, lint, unit + integration tests, doc checks
│       └── publish.yml         # npm publish workflow
├── CHANGELOG.md                # Keep-a-Changelog history; every PR adds an [Unreleased] entry
├── CODE_OF_CONDUCT.md          # Contributor Covenant v2.1 Code of Conduct
├── CONTRIBUTING.md             # Setup, check sequence, PR process
├── LICENSE                     # MIT License text
├── SECURITY.md                 # Threat model and vulnerability reporting
├── README.md
├── jest.config.js              # ts-jest ESM config; tests live under tests/
├── package.json
├── tsconfig.json               # src/ build config (emits dist/)
├── tsconfig.examples.json       # Type-check config for examples/ (npm run check:examples)
├── tsconfig.testnet.json        # Compiles testnet/helpers.ts for the harness
└── .gitignore
```

This tree is maintained by hand and lists every file and directory tracked at
the repository root. Update it whenever you add a top-level file or directory —
including new `src/` modules (e.g. `src/adapters/` entries), `docs/` pages, or
check scripts, all of which have open issues landing more of them. Intentionally
not shown: `package-lock.json` (generated lockfile), `node_modules/`, `dist/`,
`dist-testnet/`, and `coverage/` (build output), and the Rust build artifacts
under `testnet/contract/` (`target/`). `git ls-files` lists exactly what is
tracked if the tree and the repository ever disagree.

## Development

### Prerequisites

- Node.js 20 or 22 (the CI-tested versions)
- npm / pnpm / yarn
- Redis (optional — only needed for the integration tests)

### Setup

```bash
git clone https://github.com/eogenyi23-creator/typescript-backend-utils
cd typescript-backend-utils
npm install
```

### Build

```bash
npm run build
```

### Test

```bash
# Unit tests (no Redis required):
npm test

# With coverage:
npm run test:coverage

# Integration tests (requires Redis):
REDIS_URL=redis://localhost:6379 npm run test:integration
```

### Type-check examples

```bash
npm run check:examples
```

### Check README examples match example files

```bash
npm run check:readme-examples
```

### Lint

```bash
npm run lint
```

## Contributing

Contributions are welcome! See [CONTRIBUTING.md](https://github.com/eogenyi23-creator/typescript-backend-utils/blob/main/CONTRIBUTING.md) for guidelines.

## Stellar Resources

- [Soroban Documentation](https://developers.stellar.org/docs/smart-contracts)
- [Stellar SDK for JS](https://github.com/stellar/js-stellar-sdk)
- [Soroban RPC Reference](https://developers.stellar.org/docs/data/rpc)
- [Horizon API Reference](https://developers.stellar.org/api/horizon)

## License

MIT — see [LICENSE](https://github.com/eogenyi23-creator/typescript-backend-utils/blob/main/LICENSE).
