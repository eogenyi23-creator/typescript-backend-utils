# Configuration Reference

One table per module. Every default is taken from the source code and each table
includes the file and the line where the default is applied.

---

## ContractCache (`ContractCacheConfig`)

Source: [`src/contractCache.ts`](../src/contractCache.ts)

| Option | Type | Default | Meaning | Failure prevented / trade-off |
|---|---|---|---|---|
| `maxSize` | `number` | `500` (constructor: `config.maxSize ?? 500`) | Maximum number of entries in the L1 in-memory LRU cache. | Caps memory use; too low causes frequent L1 misses and extra Redis calls. |
| `redisTimeoutMs` | `number` | `200` (constructor: `config.redisTimeoutMs ?? 200`) | Redis read/write timeout in milliseconds. Each Redis call races against this deadline. | Prevents a slow Redis from blocking the request path; too low causes unnecessary cache misses under transient load. |
| `fallbackTtlSeconds` | `number` | `30` (constructor: `config.fallbackTtlSeconds ?? 30`) | Wall-clock TTL in seconds used when `liveUntilLedgerSeq` cannot be converted to a wall-clock duration (e.g. `avgLedgerCloseSecs` is not set, or `liveUntilLedgerSeq === 0`). | Prevents serving stale archived entries indefinitely; too long keeps archived entries in cache after they should have been evicted. |
| `avgLedgerCloseSecs` | `number` | `5` (constructor: `config.avgLedgerCloseSecs ?? 5`) | Assumed average ledger close time in seconds, used to convert `liveUntilLedgerSeq − currentLedger` into a wall-clock TTL for L1 and Redis. | Misconfiguring this causes entries to expire too soon (smaller value) or stay cached past their on-chain TTL (larger value). |
| `ledgerPollIntervalMs` | `number` | `4000` (constructor: `config.ledgerPollIntervalMs ?? 4_000`) | How often to re-fetch the current ledger sequence from the network, in milliseconds. | Avoids a network round-trip on every cache read; slightly less than one Soroban ledger (~5 s) keeps the sequence fresh without over-fetching. |
| `notFoundTtlSeconds` | `number` | `0` (constructor: `config.notFoundTtlSeconds ?? 0`) | Wall-clock TTL in seconds for caching "not found" results when the fetch callback returns `null`. `0` disables not-found caching (current behaviour). | Setting this above zero prevents repeated RPC calls for non-existent keys; setting it too high delays callers from seeing newly-created entries. |
| `keyPrefix` | `string` | `"soroban:"` (constructor: `config.keyPrefix ?? "soroban:"`) | Namespace prefix prepended to every Redis key written by this cache instance. Format: `${keyPrefix}${contractId}:${storageKey}`. | Isolates multiple services sharing one Redis instance; changing the prefix after deployment makes existing keys unreachable until they expire. |
| `onCacheEvent` | `(event: CacheEvent) => void` | `undefined` | Optional synchronous observer for L1/L2 hits, misses, fetches, archived results, and swallowed Redis/tracker errors. Events include the encoded cache key; error events include the original error. Observer exceptions are swallowed. | Makes cache decisions and graceful-degradation paths observable without coupling the SDK to a metrics client. Keep the callback fast and non-blocking. |

### RedisIdempotencyStore options (HorizonEventHandler)

Source: [`src/horizonEventHandler.ts`](../src/horizonEventHandler.ts)

These are constructor options for `RedisIdempotencyStore`, not part of `HorizonEventHandlerConfig`.

| Option | Type | Default | Meaning | Failure prevented / trade-off |
|---|---|---|---|---|
| `ttlSeconds` | `number` | `300` (constructor: `options.ttlSeconds ?? 300`) | TTL for idempotency keys in Redis in seconds. | Matches the default `maxAgeSeconds` of the event handler; too short allows duplicate events after key expiry, too long wastes Redis memory. |
| `keyPrefix` | `string` | `"horizon:idempotency:"` (constructor: `options.keyPrefix ?? "horizon:idempotency:"`) | Prefix for Redis keys. | Isolates idempotency keys from other namespaces in a shared Redis instance. |

### HorizonIdempotencyStore options (`HorizonIdempotencyStoreOptions`)

Constructor options for `HorizonIdempotencyStore`. These are not part of `HorizonEventHandlerConfig`.

Source: [`src/horizonEventHandler.ts`](../src/horizonEventHandler.ts)

| Option | Type | Default | Meaning | Failure prevented / trade-off |
|---|---|---|---|---|
| `ttlSeconds` | `number` | `300` (constructor: `options.ttlSeconds ?? 300`) | TTL in seconds for each in-memory entry. Expired entries are purged lazily on `mark()` (at most once per second). Matching the default `maxAgeSeconds` means the store stops growing under default use. | Too short causes the store to forget events before the replay window closes, allowing duplicates to pass through; too long wastes memory in long-running processes. |
| `maxEntries` | `number` | `undefined` (no size cap beyond TTL purge) | Maximum number of entries the store will hold. When the store is full, the oldest entry is evicted before the new one is inserted. | Caps worst-case memory use in high-volume deployments; too small risks evicting active entries if more unique events arrive within `ttlSeconds` than `maxEntries` allows. |

---

## HorizonEventHandler (`HorizonEventHandlerConfig`)

Source: [`src/horizonEventHandler.ts`](../src/horizonEventHandler.ts)

| Option | Type | Default | Meaning | Failure prevented / trade-off |
|---|---|---|---|---|
| `secret` | `string` | _(required — no default)_ | HMAC-SHA256 secret shared with the relay service. Used in `verifyHorizonSignature()`. | Required to verify event authenticity; a leaked or weak secret allows forged events. |
| `maxAgeSeconds` | `number` | `300` (handler factory: `config.maxAgeSeconds ?? 300`) | Maximum age of an event in seconds. Events older than this are rejected with 400. | Prevents replay attacks; too large allows stale events to be replayed, too small rejects events delayed by slow relays. |
| `now` | `() => number` | `Date.now` (handler factory: `config.now ?? Date.now`) | Clock function used for every age computation and idempotency-store timestamp. | Injecting a fixed clock makes boundary tests deterministic without fake timers; default matches wall-clock time. |
| `onEvent` | `(payload) => void \| Promise<void>` | `undefined` | Callback invoked asynchronously for each verified event. Errors thrown by this callback are caught and logged, never propagated. | If omitted, events are verified, deduplicated, and queued but never processed by application code. |

### HorizonEventQueue options (`HorizonEventQueueOptions`)

Constructor options for the optional event queue passed as the third argument to `createHorizonEventHandler()` / `HorizonEventHandler.create()`. These are not part of `HorizonEventHandlerConfig`.

Source: [`src/horizonEventHandler.ts`](../src/horizonEventHandler.ts)

| Option | Type | Default | Meaning | Failure prevented / trade-off |
|---|---|---|---|---|
| `maxLength` | `number` | `undefined` (unbounded) | Maximum number of buffered events. The handler never creates a queue on its own, so this only applies to an explicitly injected queue. Must be an integer ≥ 1, otherwise a `TypeError` naming `maxLength` is thrown. | Unbounded queues grow until the process restarts; too small a bound makes the handler answer 503 (or drop events) during consumer pauses. |
| `overflow` | `"reject" \| "drop-oldest"` | `"reject"` (constructor: `options.overflow ?? "reject"`) | Behaviour when the queue is full. `"reject"`: the handler responds 503 with `Retry-After: 1` and does not mark the event as seen, so the relay can redeliver it. `"drop-oldest"`: the oldest buffered event is discarded to make room and the new event is accepted. Must be one of the two literals, otherwise a `TypeError` naming `overflow` is thrown. | `"reject"` loses no events but pushes back on the relay; `"drop-oldest"` keeps the handler responsive at the cost of silently discarding the oldest buffered event. |

### HorizonEventHandlerConfig — `maxAgeSeconds` note

The same value should be used for both `HorizonEventHandlerConfig.maxAgeSeconds` and
`RedisIdempotencyStore`'s `ttlSeconds` to ensure the deduplication window matches the
replay window. The defaults (300 s each) match.

---

## RpcRateLimiter (`RpcRateLimiterConfig` + `RpcRateLimiterOptions`)

Source: [`src/rpcRateLimiter.ts`](../src/rpcRateLimiter.ts)

### Built-in tier defaults

The two built-in tiers are defined as the `TIER_CONFIGS` constant in `src/rpcRateLimiter.ts`.

| Tier | `maxTokens` | `windowSeconds` | `refillRate` |
|---|---|---|---|
| `"public"` | `60` | `60` | `1.0` token/s |
| `"authenticated"` | `300` | `60` | `5.0` tokens/s |

### `RpcRateLimiterConfig` fields

Pass these as the `config` argument to override a tier's defaults or to supply the full config for a custom tier.

| Option | Type | Default (public tier) | Meaning | Failure prevented / trade-off |
|---|---|---|---|---|
| `maxTokens` | `number` | `60` (public) / `300` (authenticated) | Bucket capacity: maximum requests allowed per window. | Caps burst traffic; too low throttles legitimate bursts, too high defeats rate limiting. |
| `windowSeconds` | `number` | `60` | Window duration in seconds, reported in the `X-RateLimit-Window` header and used as the lower bound for the Redis bucket key TTL. Not part of the token-bucket maths. | The key expires after `max(windowSeconds, ceil(maxTokens / refillRate))` seconds of inactivity, so a drained bucket is never reset to full early by key expiry. |
| `refillRate` | `number` | `1.0` (public) / `5.0` (authenticated) | Tokens added per second (lazy replenishment in the Lua script). | Controls steady-state throughput; `maxTokens / refillRate` gives the full refill time in seconds, which is also what sizes the bucket key TTL (`ceil(maxTokens / refillRate)`, never below `windowSeconds`). |

### `RpcRateLimiterOptions` fields

| Option | Type | Default | Meaning | Failure prevented / trade-off |
|---|---|---|---|---|
| `trustProxy` | `boolean` | `false` (middleware: `options.trustProxy ?? false`) | When `true`, reads the client IP from the leftmost `X-Forwarded-For` entry. When `trustedProxyHops` is also set, that option wins and the leftmost path is not used. | The leftmost entry is client-supplied and spoofable; only enable behind a proxy that overwrites the whole header. A one-time `console.warn` flags this and points at `trustedProxyHops`. |
| `trustedProxyHops` | `number` | `undefined` (middleware: `options.trustedProxyHops`) | Number of trusted reverse proxies in front of the service. When set, the client address is the `X-Forwarded-For` entry that many positions from the right of the list (`1` = the entry appended by the nearest proxy); array-form headers and comma-separated strings are both handled. Must be an integer ≥ 1, otherwise a `TypeError` is thrown at creation time. Falls back to `req.ip` / `req.socket.remoteAddress` when the list is shorter than the hop count or the header is absent. | Selects a proxy-appended address the client cannot forge, preventing per-request bucket spoofing; setting it larger than the real proxy chain degrades to the direct socket address. |
| `failOpen` | `boolean` | `true` (middleware: `options.failOpen ?? true`) | When `true`, lets requests through when Redis is unreachable. When `false`, responds 503 with `Retry-After: 1`. | `true` avoids a Redis outage blocking all traffic; `false` prevents unbounded upstream load during an outage. |
| `onError` | `(err, ctx) => void` | `undefined` (falls back to `console.error`) | Called instead of `console.error` when a Redis error occurs. Errors thrown by this callback are swallowed. | Integrates Redis error reporting with your own logging pipeline. |
| `onUnknownIdentifier` | `"unknown-bucket" \| "reject"` | `"unknown-bucket"` (middleware: `options.onUnknownIdentifier ?? "unknown-bucket"`) | Controls behaviour when no client IP can be resolved. `"unknown-bucket"` groups all such requests in one shared bucket; `"reject"` returns 429 without touching Redis. | `"unknown-bucket"` preserves historical behaviour but can cause unrelated callers to share a denial; `"reject"` avoids shared lockout at the cost of rejecting misconfigured clients. |

---

## TransactionBatcher (`TransactionBatcherConfig`)

Source: [`src/transactionBatcher.ts`](../src/transactionBatcher.ts)

| Option | Type | Default | Meaning | Failure prevented / trade-off |
|---|---|---|---|---|
| `maxConcurrency` | `number` | _(required — no default)_ | Maximum number of tasks submitting concurrently within a batch. Must be an integer ≥ 1. | Caps parallel RPC connections; too high overwhelms the RPC node, too low under-uses available throughput. |
| `batchSize` | `number` | _(required — no default)_ | Number of tasks dispatched per batch loop iteration. Must be an integer ≥ 1. | Controls how many tasks are queued at once before waiting for `maxConcurrency` to drain. |
| `retryInterval` | `number` | _(required — no default)_ | Base retry delay in milliseconds. Must be a finite number ≥ 0. | Starting point for exponential backoff; too low spams the network, too high delays recovery. |
| `maxRetries` | `number` | `3` (constructor: `maxRetries: 3`) | Maximum retry attempts per task. Must be an integer ≥ 0. | Limits total task lifetime; `0` means no retries. |
| `backoffMultiplier` | `number` | `2` (constructor: `backoffMultiplier: 2`) | Exponential backoff multiplier. Must be a finite number ≥ 1. | Controls how fast backoff grows; `1` gives flat retry intervals, `2` doubles the delay each attempt. |
| `maxJitter` | `number` | `200` (constructor: `maxJitter: 200`) | Maximum random jitter added to the backoff delay in milliseconds (additive mode only). Must be a finite number ≥ 0. The 30 s cap is applied after jitter, so a large `maxJitter` cannot push the total delay past 30,000 ms. | Prevents thundering-herd on retry; unused when `jitterMode: "full"`. |
| `jitterMode` | `"additive" \| "full"` | `"additive"` (constructor: `jitterMode: "additive"`) | `"additive"`: `Math.min(30_000, exponential + Math.random() * maxJitter)`. `"full"`: `Math.min(30_000, Math.random() * exponential)` (classic full-jitter; `maxJitter` is ignored). In both modes the cap is applied after jitter. | `"full"` gives better thundering-herd prevention under heavy load. |
| `mode` | `"batch" \| "pool"` | `"batch"` (constructor: `mode: "batch"`) | Scheduling mode. `"batch"` dispatches `batchSize` tasks and waits for the whole group to settle before starting the next (`maxConcurrency` caps parallelism inside each group). `"pool"` keeps up to `maxConcurrency` tasks running at all times, starting the next task as soon as any slot frees; `batchSize` is ignored. Must be one of the two literals, otherwise a `TypeError` naming `mode` is thrown. | `"pool"` avoids idle slots when task durations (or retry backoffs) are uneven; `"batch"` keeps the grouped dispatch order callers relied on previously. |
| `shouldRetry` | `(error, attempt) => boolean` | `() => true` (constructor: always retry) | Called after a task throws. Return `false` to reject immediately without consuming further attempts. | Allows rejecting non-transient errors (e.g. auth failures) without wasting retries. |
| `evaluate` | `(result) => "success" \| "retry" \| "fail"` | `() => "success"` (constructor: always success) | Called after a task resolves. `"retry"` follows the backoff path; `"fail"` rejects immediately with `result` in `error.cause`. | Needed for `server.sendTransaction()` which resolves with a status field instead of throwing. |

---

## WasmPipeline (`WasmPipelineConfig`)

Source: [`src/wasmPipeline.ts`](../src/wasmPipeline.ts)

| Option | Type | Default | Meaning | Failure prevented / trade-off |
|---|---|---|---|---|
| `sandboxDir` | `string` | _(required — no default)_ | Directory that all WASM file paths must resolve within. `validateWasmPath()` enforces containment and rejects directory traversal and symlinks that point outside. | Required to prevent arbitrary file reads; must be an absolute path or resolvable from the working directory. |
| `outputDir` | `string` | Same as `sandboxDir` (`outputDir = sandboxDir` in `processWasm`) | Directory where manifest JSON files are written. Created with `mkdir({ recursive: true })` if absent. | Separating manifests from WASM files avoids polluting the sandbox directory. |
| `chunkSize` | `number` | `65536` (65 KB) (`chunkSize = 65_536` in `processWasm`) | Read stream chunk size in bytes. Must be a finite integer ≥ 1 and at least `4096`; otherwise a `TypeError` naming `chunkSize` is thrown. | Prevents manifest record explosion: each chunk produces one `WasmChunkRecord`, so tiny chunks multiply memory use, gzip calls, and manifest size on large WASM files. Values of 4 KB–64 KB reduce peak memory at the cost of more gzip operations; larger values improve throughput for big WASM files. |
| `validateMagic` | `boolean` | `true` (`validateMagic = true` in `processWasm`) | Whether to validate WASM magic bytes (`\0asm`, `0x00 0x61 0x73 0x6D`). When `false`, `wasmMagicValid` is always set to `true` in the manifest. | Disabling skips the magic-byte check; useful only for testing non-WASM content through the pipeline. |
| `requireSorobanSections` | `boolean` | `false` (not set means `false`; checked in `WasmPipeline.validate()`) | When `true`, `validate()` throws if the binary lacks `contractspecv0`, `contractenvmetav0`, or `contractmetav0` custom sections. `process()` is unaffected and always records which sections are present. | Catches non-Soroban WASM files early; a standard WASM file without Soroban sections would otherwise pass magic-byte validation. |
| `writeManifest` | `boolean` | `true` (`writeManifest = true` in `processWasm`) | Whether to write the manifest JSON file. When `false`, `WasmManifest.manifestPath` is `undefined`. | Set to `false` in tests or when only the in-memory manifest is needed to avoid unnecessary file I/O. |
| `manifestName` | `string` | `${fileName}.${Date.now()}.manifest.json` (default in `processWasm`) | Custom filename for the manifest JSON. Path separators (`/` and `\`) are rejected with a `TypeError`. | A fixed name makes the manifest findable by downstream tools; the default timestamp-based name avoids overwrites. |

---

## Framework adapters

### HonoRateLimiterOptions

Source: [`src/adapters/hono.ts`](../src/adapters/hono.ts)

| Option | Type | Default | Meaning | Failure prevented / trade-off |
|---|---|---|---|---|
| `identify` | `(c: HonoContext) => string` | _(required — no default)_ | Extracts the client identifier from the Hono context. Required because the client address API differs between Node, Bun, and Cloudflare Workers. | Must be provided; a poor implementation (e.g. always returning the same string) collapses all callers into one bucket. |

### FastifyRateLimiterOptions

Source: [`src/adapters/fastify.ts`](../src/adapters/fastify.ts)

| Option | Type | Default | Meaning | Failure prevented / trade-off |
|---|---|---|---|---|
| `identify` | `(req: FastifyRequest) => string` | `(req) => req.ip` (adapter: `options?.identify ?? ((req) => req.ip)`) | Extracts the client identifier from the Fastify request. | The default uses `req.ip`, which Fastify resolves via its own `trustProxy` setting. Override to use an authenticated user ID or other per-caller key. |

