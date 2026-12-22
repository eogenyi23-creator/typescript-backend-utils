# Changelog

All notable changes to `soroban-ts-sdk` are documented here.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).
This project uses [Semantic Versioning](https://semver.org/).

---

## [Unreleased]

### 2026-12-30 — feat/84-eslint-prettier (issue #84: add ESLint and Prettier)

#### Changes
- **`eslint.config.js`** (new) — ESLint flat config using `@typescript-eslint/recommendedTypeChecked` and `eslint-config-prettier`. Applies to `src/` and `tests/`. Each rule has a one-line justification comment:
  - `@typescript-eslint/no-floating-promises` (error) — catches unhandled promise chains
  - `@typescript-eslint/no-misused-promises` (error in src, warn in tests) — catches promises passed where void/bool is expected
  - `no-async-promise-executor` (error) — prevents silent swallowing of async throws in Promise constructors
  - `prefer-promise-reject-errors` (error) — enforces rejecting with Error objects
  - `eqeqeq` (error) — eliminates `==` type coercion bugs
  - `@typescript-eslint/no-unused-vars` (error) — catches unused exports and imports; `_`-prefixed names allowed
  - `@typescript-eslint/no-explicit-any` (warn only) — integration boundary reality
- **`.prettierrc`** (new) — matches the dominant existing style: double quotes, `es5` trailing commas, 100-character print width, `lf` line endings.
- **`.prettierignore`** (new) — excludes `dist/`, `node_modules/`, `package-lock.json`.
- **`tsconfig.eslint.json`** (new) — TypeScript project context for type-aware ESLint rules; includes both `src/` and `tests/` (the main `tsconfig.json` only covers `src/`).
- **`package.json`** — `lint` now runs `tsc --noEmit && eslint src/ tests/`. Added `typecheck` alias for `tsc --noEmit` only, `lint:fix` for auto-fix, and `format`/`format:check` for Prettier.
- **Source files** — Prettier reformatted inconsistent quote styles, trailing commas, and blank-line conventions. Real ESLint findings fixed:
  - `src/adapters/express.ts`: removed unused `HorizonEventResult` import
  - `src/contractCache.ts`: added `{ cause: err }` to re-thrown `TypeError` in `serializeCacheValue` (preserves error chain); typed `Object.getPrototypeOf` result as `unknown`; typed LRU iterator result explicitly; wrapped Redis rejection `err` in `Error` to satisfy `prefer-promise-reject-errors`; removed unnecessary type assertions (auto-fixed)
  - `src/horizonEventHandler.ts`: suppressed `no-redundant-type-constituents` on `StellarEventType | string` with inline reason (the union documents known values while string allows forward-compatible relay types); typed iterator result explicitly; removed unnecessary type assertions (auto-fixed)
  - `src/transactionBatcher.ts`: refactored fallback branch to use an explicitly typed const instead of `as TransactionStatus`; removed unnecessary type assertions (auto-fixed)
  - `tests/`: removed truly unused imports across test files; prefixed dead `glob` variable with `_`; suppressed `prefer-promise-reject-errors` on intentional non-Error rejection test with reason
- **`CONTRIBUTING.md`** — updated the lint section to describe the new ESLint + Prettier setup.

#### Violations left as warnings (not suppressed as errors)
- `tests/adapters/expressHttpReceiver.test.ts`: `@typescript-eslint/no-misused-promises` on `createServer(async ...)` — the async callback is intentional for the test HTTP server; already a warning in test files.

#### Verification
```
npm run lint             → tsc + eslint exit 0 (1 warning, 0 errors)
npm run build            → exit 0
npm test                 → 450 pass, 1 pre-existing contractCache#75 failure on main
npm run check:examples   → exit 0
npm run check:readme-examples → all snippet(s) matched ✓
npm run check:claims     → rows validated ✓
```

Closes #84

### 2026-12-21 — docs/85-coc-and-templates (issue #85: add CODE_OF_CONDUCT.md and GitHub issue/PR templates)

#### Changes
- **`CODE_OF_CONDUCT.md`** (new) — added Contributor Covenant v2.1 Code of Conduct with maintainer enforcement contact and pointer to `SECURITY.md` for security advisories.
- **`.github/ISSUE_TEMPLATE/`** (new) — added `bug_report.md`, `feature_request.md`, and `config.yml` (`blank_issues_enabled: false` with security advisory contact link), prompting for file + symbol evidence, expected vs actual behaviour, reproduction, out-of-scope, acceptance criteria, and claims-audit impact.
- **`.github/PULL_REQUEST_TEMPLATE.md`** (new) — added PR checklist covering the `CONTRIBUTING.md` verification commands plus prompts for tests, `docs/claims-audit.md` rows, and `CHANGELOG.md` entries.
- **`CONTRIBUTING.md` / `README.md`** — linked `CODE_OF_CONDUCT.md` and referenced the issue/PR templates in `CONTRIBUTING.md`; updated the repository-structure tree in `README.md`.
- **`tests/communityTemplates.test.ts` / `docs/claims-audit.md`** — added unit tests verifying the governance files, templates, and `CONTRIBUTING.md` links, plus row 90 in `docs/claims-audit.md`.

Closes #85

### 2026-12-21 — fix/75-contract-cache-observability (issue #75: expose cache events)

#### Changes
- **`src/contractCache.ts`** — added the optional synchronous `ContractCacheConfig.onCacheEvent` hook and exported `CacheEvent` union for L1/L2 hits, misses, fetches, archived results, and swallowed Redis/tracker errors. Observer exceptions are swallowed so instrumentation cannot alter cache reads or writes.
- **`tests/contractCache.test.ts`** — covers the event paths, tracker fallback, and a throwing observer.
- **`README.md` / `examples/contract-cache-observability.ts`** — documents and provides a type-checkable usage example.
- **`docs/configuration.md`** — documents the new configuration option.

Closes #75

### 2026-12-29 — fix/79-add-license-file (issue #79: add missing MIT LICENSE file)

#### Changes
- **`LICENSE`** (new) — standard MIT License text, copyright `eogenyi23-creator`. The file was missing despite `package.json` declaring `"license": "MIT"` and the README linking to it; npm auto-includes it in the tarball alongside `README.md` and `package.json`.
- **`README.md`** — `LICENSE` added to the repository-structure tree.
- **`docs/claims-audit.md`** — row 89 added for the LICENSE file inclusion in `npm pack`.

#### Verification
```
npm run lint             → exit 0
npm run build            → exit 0
npm test                 → all tests pass
npm run check:examples   → exit 0
npm run check:readme-examples → all snippet(s) matched ✓
npm run check:claims     → rows validated ✓
npm pack --dry-run       → LICENSE listed in tarball contents ✓
```

Closes #79

### 2026-12-21 — fix/contract-cache-config-validation (issue #73: validate ContractCache config numbers)

#### Changes
- **`src/contractCache.ts`** — `ContractCache` constructor now validates numeric config fields and throws a `TypeError` naming the field and value when invalid: `maxSize` must be an integer >= 1; `redisTimeoutMs` a finite number > 0; `fallbackTtlSeconds` a finite number >= 1; `avgLedgerCloseSecs` a finite number > 0; `ledgerPollIntervalMs` a finite number >= 1. Undefined values keep their defaults. `LRUCache` constructor guard now also rejects non-finite `maxSize` values.

### 2026-12-21 — fix/76-horizon-body-size-limit (issue #76: bound Horizon event request bodies)

#### Changes
- **`src/horizonEventHandler.ts`** — added `maxBodyBytes` (default 1 MiB); requests above the configured limit receive HTTP 413 before HMAC verification or JSON parsing. The pure signature and payload-validation helpers are unchanged.
- **`examples/horizon-event-receiver.ts`** — checks Content-Length and enforces the same 1 MiB cap while streaming, without retaining chunks after the limit is exceeded.
- **`SECURITY.md`** — documents the application limit and recommends an independent reverse-proxy request-size cap.
- **`tests/horizonEventHandler.test.ts`** — covers early rejection without body access, successful handling below the configured limit, and invalid limit configuration.


### 2026-12-21 — fix/idempotency-timestamp-77 (issue #77: persist Redis idempotency timestamps consistently)

#### Changes
- **`src/horizonEventHandler.ts`** — `RedisIdempotencyStore.mark()` now stores
  the event timestamp as `String(ts)`, matching `hasAndMark()` while preserving
  the existing Redis key layout and `SET EX NX` options.

### 2026-12-28 — fix/reject-empty-secret-54 (issue #54: reject empty secret and remove dev-secret fallback)

#### Changes
- **`src/horizonEventHandler.ts`** — `createHorizonEventHandler()` now throws a
  `TypeError` when `config.secret` is empty or whitespace-only, before any
  request is served. An empty HMAC key signs every payload (all signatures
  verify), so a misconfigured empty secret is a critical authentication bypass.
- **`examples/horizon-event-handler.ts`** — removed the `?? 'dev-secret'`
  fallback; the example now throws a clear `Error` when
  `HORIZON_WEBHOOK_SECRET` is not set, so developers copying it are forced to
  supply a real secret.
- **`README.md`** — the `horizon-event-handler` snippet updated to match the
  example file (required by `npm run check:readme-examples`).
- **`SECURITY.md`** — `horizonEventHandler` section gains a leading bullet
  recommending a random secret of at least 32 bytes and noting that
  `createHorizonEventHandler()` rejects empty/whitespace-only values.
- **`tests/horizonEventHandler.test.ts`** — new
  `createHorizonEventHandler — secret validation (issue #54)` describe block:
  empty string, whitespace-only, tab-only, a normal non-empty secret, and
  `HorizonEventHandler.create()` with an empty secret.
- **`docs/claims-audit.md`** — row 87 added.

#### Verification
```
npm run lint             → exit 0
npm run build            → exit 0
npm test                 → all tests pass
npm run check:examples   → exit 0
npm run check:readme-examples → all snippet(s) matched ✓
npm run check:claims     → rows validated ✓
```

Closes #54

### 2026-12-27 — docs/transaction-batcher-sequence-numbers (issue #47: document sequence-number handling for concurrent submission)

#### Changes
- **`docs/sequence-numbers.md`** (new) — explains why concurrent submission from one source account fails with `txBadSeq`, and documents the two practical strategies: `maxConcurrency: 1` and channel accounts. Links to Stellar developer documentation.
- **`examples/transaction-batcher-channel-accounts.ts`** (new) — stand-in build/submit example distributing tasks across a list of channel accounts; type-checks under `npm run check:examples`.
- **`README.md`** — Transaction Batcher section now links to the new doc and example, warns inside the batcher snippet about concurrent tasks sharing a source account, and lists both new files in the repository-structure tree.
- **`SECURITY.md`** — `transactionBatcher` section now names the two strategies instead of the vague "implement appropriate sequence number management" placeholder.
- **`docs/claims-audit.md`** — row 86 records the sequence-number statement as `not verified` in-repo (it rests on Stellar's documented transaction-validity rules, not on code or tests here).

#### Verification
```
npm run lint             → exit 0
npm run build            → exit 0
npm test                 → all tests pass
npm run check:examples   → exit 0
npm run check:readme-examples → all snippet(s) matched ✓
npm run check:claims     → rows validated ✓
```

Closes #47

### 2026-12-20 — fix/rate-limiter-config-validation (issue #36: validate limiter config and tier at creation instead of failing inside Lua)

#### Changes
- **`src/rpcRateLimiter.ts`** — a new `validateResolvedConfig()` helper is
  called at the end of `createRpcRateLimiter()` after the config is merged.
  It throws a `TypeError` naming the offending field when: `maxTokens` is not a
  finite number or is `< 1`; `refillRate` is not a finite number or is `<= 0`
  (a zero refill rate divides by zero in the Lua script and returns an infinite
  `retryAfter`); `windowSeconds` is not a finite number or is `<= 0`; or
  `endpoint` is not a non-empty string. String values, `NaN`, `Infinity`, and
  negatives are all rejected. A partial config override on a built-in tier
  merges before validation, so only the final resolved values are checked.
- **`tests/rpcRateLimiter.test.ts`** — a new `creation-time config validation
  (issue #36)` describe block with 16 tests covering every invalid value
  category, the error-message field-naming requirement, the partial-override
  happy path, and the fully valid custom config happy path.
- **`docs/claims-audit.md`** — rows 83–85 added for the new validation
  behaviour.

#### Verification
```
npm run lint             → exit 0
npm run build            → exit 0
npm test                 → all tests pass
npm run check:examples   → exit 0
npm run check:readme-examples → all snippet(s) matched ✓
npm run check:claims     → rows validated ✓
```

Closes #36

### 2026-12-20 — fix/rate-limiter-retry-after-header (issue #38: send the standard Retry-After header on 429 responses)

#### Changes
- **`src/rpcRateLimiter.ts`** — the `!allowed` branch now also sets the
  standard `Retry-After` header to the same whole-seconds value as the existing
  `X-RateLimit-Retry-After`, so HTTP clients, proxies, and SDKs that read only
  the standard header honour the backoff. `X-RateLimit-Retry-After` is kept
  unchanged for existing consumers. The module header lists the behaviour. No
  change to the JSON body or the other headers.
- **`tests/rpcRateLimiter.test.ts`** — two new tests: on a 429 both headers are
  present with the same positive value, and on an allowed request neither
  `Retry-After` nor `X-RateLimit-Retry-After` is set.
- **`README.md`** — the RPC Rate Limiter intro now states that rejected requests
  carry both headers with the same value.
- **`docs/claims-audit.md`** — row 21 updated to cover both headers and the
  allowed-request absence.

#### Verification
```
npm run lint             → exit 0
npm run build            → exit 0
npm test                 → all tests pass
npm run check:examples   → exit 0
npm run check:readme-examples → all snippet(s) matched ✓
npm run check:claims     → rows validated ✓
```

Closes #38

### 2026-12-20 — fix/rate-limiter-trusted-proxy-hops (issue #35: stop trusting the spoofable leftmost X-Forwarded-For entry)

#### Changes
- **`src/rpcRateLimiter.ts`** — new `RpcRateLimiterOptions.trustedProxyHops`
  (integer ≥ 1, validated at creation time with a `TypeError` naming the field).
  When set, `resolveIdentifier()` picks the `X-Forwarded-For` entry that many
  positions from the **right** of the list — `trustedProxyHops: 1` selects the
  entry appended by the nearest proxy, which a client cannot forge because
  proxies append to the right of whatever the client sent. Array-form headers
  and comma-separated strings are both parsed by a new
  `parseForwardedFor()` helper. When the list is shorter than the hop count or
  the header is absent, resolution falls back to `req.ip` /
  `req.socket.remoteAddress` instead of trusting a client-supplied entry.
  `trustProxy: true` without `trustedProxyHops` keeps the historical leftmost
  behaviour, but now logs one `console.warn` per process (module-level flag,
  reset helper `_resetTrustProxyWarning()` for tests) stating that the leftmost
  value is spoofable and recommending `trustedProxyHops`. The `trustProxy` and
  new option doc comments, and the module header, describe the rule.
- **`tests/rpcRateLimiter.test.ts`** — new
  `trustedProxyHops (rightmost X-Forwarded-For selection)` describe: a spoofed
  client-supplied prefix plus a constant proxy-appended entry shares one bucket
  (second request 429); the bucket key equals the proxy-appended entry; the
  array-form header and a hop count of 2 are covered; hops beyond the list
  length and an absent header fall back to the socket/`req.ip` address;
  `trustedProxyHops` overrides the `trustProxy` leftmost path; invalid hop
  values throw `TypeError`; the spoofability warning fires exactly once per
  process and not at all when `trustedProxyHops` is set. Existing leftmost
  `trustProxy` tests are unchanged and still pass.
- **`README.md`** — new "Behind a reverse proxy" paragraph in the RPC Rate
  Limiter section documents `trustedProxyHops`, the fallback rule, and the
  spoofable-leftmost caveat behind plain `trustProxy`.
- **`SECURITY.md`** — the `rpcRateLimiter` section gains a leading bullet on
  `X-Forwarded-For` spoofing, rightmost hop selection, and the fallback.
- **`docs/configuration.md`** — `trustProxy` row updated and a
  `trustedProxyHops` row added to `RpcRateLimiterOptions`.
- **`docs/claims-audit.md`** — row 22 rewritten for the hop rule; rows 81–82
  added.

#### Verification
```
npm run lint             → exit 0
npm run build            → exit 0
npm test                 → all tests pass
npm run check:examples   → exit 0
npm run check:readme-examples → all snippet(s) matched ✓
npm run check:claims     → rows validated ✓
```

Closes #35

### 2026-12-20 — fix/rate-limiter-bucket-ttl (issue #37: size the Redis bucket key TTL to the full refill time)

#### Changes
- **`src/rpcRateLimiter.ts`** — new exported helper `computeBucketTtlSeconds()`
  returns `max(windowSeconds, ceil(maxTokens / refillRate))`. `runTokenBucket()`
  passes that value to the Lua script as `ARGV[4]`, and the script now applies
  it directly (`redis.call('EXPIRE', key, ttl_sec)`) instead of doubling
  `windowSeconds`. Previously the TTL was always `2 × windowSeconds`, so a
  client who drained a slow-refilling bucket (e.g. `maxTokens: 100`,
  `refillRate: 0.01`, `windowSeconds: 60`) received a brand-new full bucket
  120 s later instead of the ~1.2 tokens the refill rate allows. The
  `RpcRateLimiterConfig` field doc comments now explain how `windowSeconds`,
  `refillRate`, and `maxTokens` relate, and the module header lists the TTL
  rule.
- **`src/index.ts`** — `computeBucketTtlSeconds` added to the rate-limiter
  re-exports.
- **`tests/rpcRateLimiter.test.ts`** — new `bucket key TTL` describe with a
  capturing fake `redis.eval`: the TTL argument is asserted for a slow-refill
  config (`10000`, explicitly greater than the old `120`), a fast-refill config
  (`60`), and the default public and authenticated tiers (`60`), plus direct
  `computeBucketTtlSeconds()` cases including a fractional refill time rounding
  up.
- **`tests/integration/redis.test.ts`** — new real-Redis test (still gated on
  `REDIS_URL`) drains a `maxTokens: 100, refillRate: 0.01, windowSeconds: 60`
  bucket and asserts `redis.ttl()` on the live key is at least the 10,000 s
  time-to-full (and at most that value plus 5 s).
- **`README.md`** — the RPC Rate Limiter section gains a paragraph explaining
  how `maxTokens`, `refillRate`, and `windowSeconds` relate and how the bucket
  key TTL is sized, referencing the existing example config.
- **`docs/configuration.md`** — `windowSeconds` and `refillRate` rows updated:
  the TTL rule is `max(windowSeconds, ceil(maxTokens / refillRate))`, replacing
  the stale "`windowSeconds * 2`" description.
- **`docs/claims-audit.md`** — row 80 added.

#### Verification
```
npm run lint             → exit 0
npm run build            → exit 0
npm test                 → all tests pass
npm run check:examples   → exit 0
npm run check:readme-examples → all snippet(s) matched ✓
npm run check:claims     → rows validated ✓
```

Closes #37

### 2026-12-24 — fix/contract-cache-public-entry-type (issue #74: export CacheEntry<T> and remove StoredEntry from public signatures)

#### Changes
- **`src/contractCache.ts`** — introduced and exported `CacheEntry<T>` as the
  public result type for live cache entries. It carries the shared
  `entryArchived: false` discriminant plus `value`, `liveUntilLedgerSeq`, and
  `durability`, so `get()`'s result union (`CacheEntry<T> |
  ArchivedEntryResult | NotFoundResult | undefined`) narrows with plain `if`
  checks and no casts. `getOrFetch()` now returns the same union without the
  miss branch (`CacheResult<T> = CacheEntry<T> | ArchivedEntryResult |
  NotFoundResult`), and its live results include `liveUntilLedgerSeq` and
  `durability` alongside `value`. The internal `StoredEntry<T>` (which also
  carries `expiresAt`) no longer appears in any public signature, and the
  internal `entryArchived`/`notFound` narrowing casts inside `getOrFetch()`
  are gone. No key-format or caching behaviour change.
- **`src/index.ts`** — `CacheEntry` added to the contractCache re-exports.
- **`tests/contractCache.test.ts`** — three new tests in
  `ContractCache — CacheEntry public type`: live-entry path returns no
  `expiresAt` field; all three result shapes discriminate correctly without
  casts; `CacheEntry<number>` assignability check confirms no internal field
  leaks. Two pre-existing live-entry assertions now check the public
  `CacheEntry` shape (`entryArchived: false`, `value`, no `expiresAt`) instead
  of the absence of an `entryArchived` property.
- **`README.md`** — new "Return shapes from `get()` and `getOrFetch()`" table
  documents `CacheEntry<T>`, `ArchivedEntryResult`, `NotFoundResult`, and
  `undefined`, with a discrimination example.
- **`examples/contract-cache.ts`** — compile-level consumer added: the example
  names `CacheEntry`, `ArchivedEntryResult`, and `NotFoundResult`, reads
  `cache.get()`, and discriminates the union without casts
  (verified by `npm run check:examples`).
- **`docs/claims-audit.md`** — rows 78–79 added.
- **`tests/rpcRateLimiter.test.ts`** — restored the missing `validateTierName`
  import so the suite compiles again (pre-existing breakage on `main`; the
  `validateTierName` claims rows point at these tests).

#### Verification
```
npm run lint             → exit 0
npm run build            → exit 0
npm test                 → all tests pass
npm run check:examples   → exit 0
npm run check:readme-examples → all snippet(s) matched ✓
npm run check:claims     → rows validated ✓
```

Closes #74

### 2026-12-23 — fix/redis-cluster-claim-67 (issue #67: correct the Redis Cluster claim and pin one-key Lua usage with a test)

#### Changes
- **`SECURITY.md`** — rewrote the `rpcRateLimiter` Cluster sentence: the Lua
  script touches exactly one key per call, so each bucket lives on one node
  with no hash-tag or cross-slot coordination needed. Cluster behaviour is
  untested; only single-instance Redis is covered by CI.
- **`docs/claims-audit.md`** — row 46 changed from `code-only` to
  `test-backed`: the claim now states the script passes exactly one key and
  names the two new tests that pin that behaviour. The old "not Cluster" and
  "hash to same slot" wording is replaced with the accurate description.
- **`tests/rpcRateLimiter.test.ts`** — new `Lua script key count` describe
  block with two tests: one asserts `numKeys === 1` and that the captured key
  matches the expected bucket key format; the second asserts the same for the
  `authenticated` tier. Both fail if a second key is ever passed to the script.

#### Verification
```
npm run lint             → exit 0
npm run build            → exit 0
npm test                 → all tests pass
npm run check:examples   → exit 0
npm run check:readme-examples → all snippet(s) matched ✓
npm run check:claims     → rows validated ✓
```

Closes #67

---

### 2026-12-22 — fix/contract-cache-redis-timeout-leak (issue #63: clear timeout timer after every Redis call)

#### Changes
- **`src/contractCache.ts`** — `_redisWithTimeout()` now keeps the timer handle and
  calls `clearTimeout` in both the resolve and reject paths, so the pending
  timer is always cancelled once the Redis call completes. Previously the method
  used `Promise.race` with a bare `setTimeout` that was never cleared when Redis
  answered first, leaving one live timer per Redis call for up to `redisTimeoutMs`
  (200 ms default). Under load this produced many concurrent pending timers, and
  short scripts stayed alive longer than necessary.
- **`tests/contractCache.test.ts`** — new `ContractCache — Redis timeout timer cleanup`
  describe block with three tests using `jest.useFakeTimers()`:
  `jest.getTimerCount() === 0` after a successful Redis get, after a Redis error,
  and after a timeout fires (`jest.advanceTimersByTime` triggers the 200 ms
  timer, then the cache resolves via graceful degradation with zero pending
  timers remaining).

#### Verification
```
npm run lint             → exit 0
npm run build            → exit 0
npm test                 → all tests pass
npm run check:examples   → exit 0
npm run check:readme-examples → all snippet(s) matched ✓
npm run check:claims     → rows validated ✓
```

Closes #63

---

### 2026-12-21 — fix/contract-cache-getorfetch-archived (issue #61: getOrFetch returns an already-archived entry as live)

#### Changes
- **`src/contractCache.ts`** — `getOrFetch()` now applies the same liveness
  rule as `_checkLiveness()` to the freshly-fetched entry before returning.
  Previously the method always returned `{ entryArchived: false, value }` after
  a fetch, even when the RPC-returned entry had `liveUntilLedgerSeq === 0` or
  `fetchedAtLedger > liveUntilLedgerSeq`, meaning the caller was told the entry
  was live when it was already archived. Now:
  - **Persistent and not live** (`liveUntilLedgerSeq === 0` or
    `fetchedAtLedger > liveUntilLedgerSeq`): the entry is stored so a later
    `get()` returns `ArchivedEntryResult`, and this call returns
    `ArchivedEntryResult` immediately.
  - **Temporary and not live**: the entry is not cached (it is gone on-chain
    with no restore path), and the value is returned with
    `{ entryArchived: false }` so the caller still receives the freshly-fetched
    data. The absence of caching prevents serving stale data to future callers.
  - **Live entry**: unchanged — stored and returned as before.
  The method doc comment is updated to explain both behaviours explicitly.
- **`tests/contractCache.test.ts`** — added `ArchivedEntryResult` to the import;
  six new tests added in the `ContractCache — getOrFetch` describe block:
  persistent with `liveUntilLedgerSeq: 0`, persistent with
  `liveUntilLedgerSeq < fetchedAtLedger`, temporary in both expired cases,
  a live entry (unchanged result), and concurrent callers through the stampede
  lock all receiving the same archived result.
- **`docs/claims-audit.md`** — rows 5 and 7 updated to mention `getOrFetch()`;
  four new rows added (71–74).

#### Verification
```
npm run lint             → exit 0
npm run build            → exit 0
npm test                 → all tests pass
npm run check:examples   → exit 0
npm run check:readme-examples → all snippet(s) matched ✓
npm run check:claims     → rows validated ✓
```

Closes #61

---

### 2026-12-20 — fix/batcher-sleep-listener-leak (issue #45: sleep() leaks one abort listener per retry delay)

#### Changes
- **`src/transactionBatcher.ts`** — `sleep()` now removes the abort listener when
  the timer fires normally. Previously `signal.addEventListener("abort", …,
  { once: true })` registered the listener but never removed it when the timer
  resolved, so a long-lived `AbortSignal` shared across many batcher runs
  accumulated one listener per retry delay (Node emits
  `MaxListenersExceededWarning` at 11). The fix names the listener function
  `onAbort` and calls `signal.removeEventListener("abort", onAbort)` inside the
  `setTimeout` callback before resolving. Behaviour for an already-aborted
  signal and for aborting during sleep is unchanged.
- **`tests/transactionBatcher.test.ts`** — new `sleep listener cleanup` describe
  block with one test: a fake `AbortSignal` counts `addEventListener` and
  `removeEventListener` calls; after three tasks each retrying once (three
  normal sleeps), `removeCount` equals `addCount` (both 3).
- **`docs/claims-audit.md`** — row 66 added.

#### Verification
```
npm run lint             → exit 0
npm run build            → exit 0
npm test                 → all tests pass
npm run check:examples   → exit 0
npm run check:readme-examples → all snippet(s) matched ✓
npm run check:claims     → rows validated ✓
```

Closes #45

---

### 2026-12-19 — fix/lru-has-recency-semantics (issue #89: pin and document LRUCache recency semantics)

#### Changes
- **`src/contractCache.ts`** — `LRUCache` now has a single, documented
  recency rule. `has()` refreshes recency exactly like `get()`: after the
  wall-clock expiry check it deletes and re-sets the entry, moving it to the
  MRU position, so a probe counts as a use and protects the entry from
  eviction. Previously `has()` only inspected the map and left the entry at
  its old recency position, so mixed `has()`/`get()` workloads could evict
  entries the probe traffic was implicitly protecting. Added
  `LRUCache.peek(key)` — a read that deliberately does not refresh recency
  (returns a deep clone, treats expired entries as absent and removes them
  lazily). The `LRUCache` class doc now states which operations count as a
  use (`get`, `has`, `set`), which do not (`peek`, `delete`), and requires any
  future invalidation helper (e.g. a prefix-based `deleteByPrefix`) to stay
  consistent with that rule: removal only, never a recency refresh.
- **`tests/contractCache.test.ts`** — new tests pin the rule at the eviction
  boundary: fill to capacity, probe one cold entry with `has()`, insert past
  capacity and assert the unprobed neighbour was evicted; the mirrored test
  asserts `peek()` does not protect the cold entry. Also covers `peek()`
  deep-clone isolation and `has()` treating expired entries as absent.
- **`README.md`** — Contract State Cache section now states the touch rule
  (`get`/`has`/`set` refresh recency; `peek()` does not).
- **`docs/claims-audit.md`** — rows 64–65 added for the `has()` recency
  refresh and the non-refreshing `peek()`.

#### Verification
```
npm run lint             → exit 0
npm run build            → exit 0
npm test                 → all unit tests passed, integration skipped (no REDIS_URL)
npm run check:examples   → exit 0
npm run check:readme-examples → all snippet(s) matched ✓
npm run check:claims     → 65 rows validated ✓
```

Closes #89

---

### 2026-12-02 — feat/wasm-soroban-section-parser (issue #58: detect Soroban contracts by reading custom sections)

#### Changes
- **`src/wasmPipeline.ts`** — new dependency-free `parseWasmSections(buf)` function
  that walks the WebAssembly binary sections after the 8-byte header, reads
  section ids and unsigned LEB128 sizes, and collects the names of all custom
  sections (id 0). Never throws — reports truncated or malformed input as
  warnings. New exported types: `WasmSectionParseResult`.
  New `WasmManifest` fields: `wasmVersionValid`, `customSections`,
  `hasContractSpec`, `hasContractEnvMeta`, `hasContractMeta`, `warnings`.
  New `WasmPipelineConfig` field: `requireSorobanSections?: boolean` (default
  false) — when true, `validate()` throws if the binary lacks all three
  Soroban sections.
- **`src/index.ts`** — exports `parseWasmSections` and `WasmSectionParseResult`.
- **`examples/wasm-pipeline.ts`** — updated to show `wasmMagicValid` and
  `integrityVerified` with accurate labels (also fixes #57 on this branch).
- **`README.md`** — WASM section description updated; `<!-- example: wasm-pipeline -->`
  snippet updated to match the example file.
- **`tests/wasmPipeline.test.ts`** — 25 new parser tests: valid module with
  and without the three Soroban sections, truncated LEB128, section size past
  end of file, empty module, 4-byte header, wrong magic bytes, huge declared
  size, fuzz-style test with 200 seeded random buffers (never throws), and
  `processWasm` manifest field tests including a CI fixture check for the
  real `kv-test` WASM.
- **`docs/claims-audit.md`** — rows 59–63 added for the parser and manifest
  fields.

#### Verification
```
npm run lint             → exit 0
npm run build            → exit 0
npm test                 → 240 passed, 6 skipped (integration), 0 failed
npm run check:examples   → exit 0
npm run check:readme-examples → all 7 snippet(s) matched. ✓
npm run check:claims     → 63 rows validated. ✓
```

Closes #58

---

### 2026-12-01 — feat/rpc-fastify-adapter (issue #42: Fastify preHandler adapter)

#### Changes
- **`src/adapters/fastify.ts`** (new) — exports `fastifyRateLimiter(limiter, { identify? })`,
  returning an async Fastify preHandler-style function. Default `identify` is
  `(req) => req.ip`. On rejection the adapter sets `X-RateLimit-Retry-After`,
  replies 429 with a JSON body and returns the reply. No `fastify` package
  dependency — uses a small local structural interface for the parts of
  request/reply touched.
- **`src/index.ts`** — exports `fastifyRateLimiter` and its types.
- **`tests/adapters/fastify.test.ts`** (new) — 6 tests: allowed request (void
  return, headers), rejected request (status 429, body, Retry-After header),
  default `request.ip` identifier, custom `identify`, and `identify` throwing.
- **`examples/fastify-adapter.ts`** (new) — type-checks under `npm run check:examples`.
- **`README.md`** — Fastify adapter example added with `<!-- example: fastify-adapter -->` marker.
- **`docs/claims-audit.md`** — rows 56–58 added.
- **`SECURITY.md`** — adapter list updated.

#### Verification
```
npm run lint             → exit 0
npm run build            → exit 0
npm test                 → 229 passed, 0 failed
npm run check:examples   → exit 0
npm run check:readme-examples → all 7 snippet(s) matched. ✓
npm run check:claims     → 58 rows validated. ✓
```

#### Limits
No runtime Fastify dependency; adapter typed structurally. No plugin
registration helper; no trustProxy logic (Fastify has its own).

Closes #42

---

### 2026-12-01 — feat/rpc-hono-adapter (issue #41: Hono middleware adapter)

#### Changes
- **`src/adapters/hono.ts`** (new) — exports `honoRateLimiter(limiter, { identify })`.
  `identify` is a required `(c) => string` callback — no default because the
  client address differs between Node, Bun and Cloudflare Workers. Calls
  `limiter.check()`; on rejection returns a 429 JSON response with the same
  `X-RateLimit-*` headers as the Express middleware; otherwise sets
  `X-RateLimit-Remaining` and calls `next()`. No `hono` package dependency.
- **`src/index.ts`** — exports `honoRateLimiter` and its types.
- **`tests/adapters/hono.test.ts`** (new) — 4 tests: allowed request (next called,
  headers), rejected request (status 429, body), `X-RateLimit-Retry-After` on
  429, and `identify` throwing.
- **`examples/hono-adapter.ts`** (new) — type-checks under `npm run check:examples`.
- **`README.md`** — Hono adapter example added with `<!-- example: hono-adapter -->` marker.
- **`docs/claims-audit.md`** — rows 54–55 added.
- **`SECURITY.md`** — adapter list updated.
- **`src/rpcRateLimiter.ts`** header comment updated to list Hono and Fastify adapters.

#### Verification
```
npm run lint             → exit 0
npm run build            → exit 0
npm test                 → 229 passed, 0 failed
npm run check:examples   → exit 0
npm run check:readme-examples → all 7 snippet(s) matched. ✓
npm run check:claims     → 58 rows validated. ✓
```

#### Limits
No runtime Hono dependency; adapter typed structurally. No runtime-specific
IP detection (by design — `identify` is required for this reason).

Closes #41

---

### 2026-12-01 — feat/rpc-check-method (issue #40: RpcRateLimiter.check(identifier))

#### Changes
- **`src/rpcRateLimiter.ts`** — refactored the Redis Lua call into a shared
  internal function `runTokenBucket(redis, bucketKey, config)`. Both the
  middleware handler and the new `check()` method call it.
  `RpcRateLimiter.check(identifier: string): Promise<RateLimitResult>` added —
  uses the same `rl:<endpoint>:<tier>:<identifier>` bucket key format as the
  middleware so both share state. On Redis error resolves with
  `{ allowed: true, remaining: maxTokens, retryAfter: 0 }`. `RpcRateLimiter`
  constructor updated to store the resolved config and options so `check()` can
  access them without duplicating setup.
- **`tests/rpcRateLimiter.test.ts`** — 7 new tests for `check()`: fresh bucket
  returns allowed, exhausted bucket returns denied, `check()` and `middleware()`
  share the same bucket, `remaining`/`retryAfter` match middleware headers for
  the same call sequence, fail-open on Redis error, and `onError` called on
  Redis error.
- **`examples/rpc-rate-limiter.ts`** — added non-Express `check()` example.
- **`README.md`** — `check()` usage added to the RPC Rate Limiter section.
- **`docs/claims-audit.md`** — rows 51–53 added.

#### Verification
```
npm run lint             → exit 0
npm run build            → exit 0
npm test                 → 229 passed, 0 failed
npm run check:examples   → exit 0
npm run check:readme-examples → all 7 snippet(s) matched. ✓
npm run check:claims     → 58 rows validated. ✓
```

#### Limits
Middleware behaviour and all existing headers unchanged.

Closes #40

---

### 2026-12-01 — feat/rpc-on-error-fail-open (issue #39: onError hook and failOpen:false)

#### Changes
- **`src/rpcRateLimiter.ts`** — two new optional fields on `RpcRateLimiterOptions`:
  - `onError?: (err: unknown, ctx: { endpoint: string; identifier: string }) => void`
    — called instead of `console.error` when set; errors thrown by `onError` are
    swallowed.
  - `failOpen?: boolean` (default `true`) — when `false`, a Redis error causes the
    middleware to respond 503 with a JSON body and `Retry-After: 1` instead of
    calling `next()`.
- **`tests/rpcRateLimiter.test.ts`** — 5 new tests: `onError` receives error and
  context, `onError` throwing does not break the request path, `failOpen: false`
  returns 503, `failOpen: false` sets `Retry-After: 1`, `onError` called before
  503 when `failOpen: false`.
- **`README.md`** — `check()` example in the RPC section makes the fail-open
  behaviour visible in context.
- **`SECURITY.md`** — `rpcRateLimiter` section updated: explains `failOpen: false`
  trade-off and `onError` usage.
- **`docs/claims-audit.md`** — rows 47–50 added; row 19 updated.

#### Verification
```
npm run lint             → exit 0
npm run build            → exit 0
npm test                 → 229 passed, 0 failed
npm run check:examples   → exit 0
npm run check:readme-examples → all 7 snippet(s) matched. ✓
npm run check:claims     → 58 rows validated. ✓
```

#### Limits
Default behaviour (log, fail open) unchanged; all existing tests pass.
No retries, no circuit breaker.

Closes #39

---

### 2026-11-27 — docs/testnet-evidence (Task 4: changelog record of the recorded testnet run)

#### Changes
- This entry. A dated record of the completed documentation work for
  `docs/testnet-evidence` (Tasks 1–3 of this part).
- No changes to `src/`, `testnet/run.mjs` behaviour, or tests. Documentation
  only.

#### Why
Every task in this part needs an honest dated record of what was changed, what
was verified, and what the limits are.

#### Verification
All commands from the task contract were run in this workspace on
2026-11-27 after Task 3 (results in the Task 3 entry above): `npm run lint`,
`npm run build`, `npm test -- --testPathIgnorePatterns="tests/integration"`,
`npm run check:examples`, `npm run check:readme-examples`,
`npm run check:claims`.

#### Limits
The recorded run remains a single run on one day (2026-11-27) with throwaway
accounts and one minimal contract fixture (`kv-test`). The changelog records
documentation; it does not add runtime evidence of its own.

### 2026-11-27 — docs/testnet-evidence (Task 3: replace every "not yet run" claim with the real status)

#### Changes
- **`docs/claims-audit.md`** — the live-evidence table is updated with the real
  results, the run date and time (2026-11-27 16:06:30 UTC), and the merge
  commit (`697d469`, PR #33).  Every row is labelled by where it ran (testnet /
  local Redis / local HTTP).  Rows L1–L5 are now PASS with evidence (contract
  ID, WASM hash, and the two re-confirmed transaction hashes with links).
  Row L6 is PASS against a single local Redis 7.0.15 (cluster untested).  The
  "not yet run" wording in the live-evidence intro is replaced by the real
  status.  `npm run check:claims` still validates the table.
- **`docs/claims-audit.md`** — L5's check description updated to
  `stellar contract upload` (the command actually used; `install` is the
  deprecated form).
- **`SECURITY.md`** — the "live-evidence table lists claims … have not yet been
  executed" sentence replaced with the real status (table records the run date
  and result).  The `wasmPipeline` section now states the hash match against
  the network was verified on 2026-11-27 (WASM hash
  `cf46518c3c6cc678788e52340431638a21d56c1c42822dc2643f1af0e4f10391`, harness
  check A1) with a link to `docs/testnet-run.md`.
- No "not yet run"-type wording remains outside the historical CHANGELOG
  entries (which are never edited) and the NOT-covered/limits lists.
- The harness header (`testnet/run.mjs`) and `README.md` contain no
  "not yet run" statements about the harness; the README's npm-publication
  line ("not yet confirmed as published on npm") is a separate, unchanged
  claim.
- **`README.md`** (Task 2) — a "Verified against Stellar testnet" section near
  the top records: the run date, what ran, the contract ID
  `CBKCMVFQZE7X6QA4VKAWE3IKBYUJBEBTTSGZY7BWQG3WFW52JC5UMZLQ` (with explorer
  link), the WASM hash, both transaction links, which checks ran against the
  testnet (A, B, C), against a local Redis (D), and locally over HTTP (E), the
  limits, the reproduce commands, and a link to `docs/testnet-run.md`.

#### Why
The claims audit, SECURITY.md and README previously said the live run had not
happened.  After the real run, keeping that wording would be a false claim in
the opposite direction: the docs would understate what has been verified.
Every row now states exactly what ran, where, when, and what it does not
cover.

#### Verification
```
npm run lint                     → exit 0
npm run build                    → exit 0
npm test -- --testPathIgnorePatterns="tests/integration"
  → 202 passed, 0 failed, 0 skipped
npm run check:examples           → exit 0
npm run check:readme-examples    → all 5 snippet(s) matched. ✓
npm run check:claims             → 46 rows validated. ✓
```

#### Limits
Row L4's relay-forwarded events remain untested (check E ran local HTTP
only).  The recorded run is a single run on one day with throwaway accounts
and one minimal contract fixture.

### 2026-11-27 — docs/testnet-evidence (Task 1: record the real testnet run in docs/testnet-run.md)

#### Changes
- **`docs/testnet-run.md`** (new) — full record of the real run:
  - Run date and time (2026-11-27 at 16:06:30 UTC), environment (GitHub
    Codespace, Node v24.22.2, stellar CLI 30.0.1, Redis 7.0.15 on localhost,
    `Test SDF Network ; September 2015`,
    `https://soroban-testnet.stellar.org`, throwaway Friendbot-funded
    accounts removed from the CLI key store afterwards).
  - The exact commands used (`npm run testnet:preflight`, then
    `REDIS_URL=redis://localhost:6379 npm run testnet`).
  - The full terminal output in a code block.
  - A table of the 18 checks (ID, module, what it asserts, result, evidence,
    and where each ran: testnet / local Redis / local HTTP).
  - The contract ID
    `CBKCMVFQZE7X6QA4VKAWE3IKBYUJBEBTTSGZY7BWQG3WFW52JC5UMZLQ` with its
    explorer link, the WASM hash
    `cf46518c3c6cc678788e52340431638a21d56c1c42822dc2643f1af0e4f10391`, and
    the two re-confirmed transaction hashes with links.
  - Note that both transaction hashes were re-checked against
    `https://soroban-testnet.stellar.org` via the RPC `getTransaction` method
    on 2026-11-27, both returning `"status": "SUCCESS"`.
  - The earlier-runs paragraph (the `--no-fund` CLI failure, the 12:29 UTC
    run with the fail-open rate-limiter, and the review findings — all fixed
    and merged before the recorded run).
  - "What this proves / does not prove" from the NOT-covered list, including
    the synthetic mock IP note (`10.1.23228.152` is not a real address).
- No changes to `src/`, `testnet/run.mjs` behaviour, or tests.

#### Why
The run happened; the repo must record it exactly, with the real IDs, hashes
and links, and with the limits stated plainly so nothing unverified is
implied.

#### Verification
```
npm run lint                     → exit 0
npm run build                    → exit 0
npm test -- --testPathIgnorePatterns="tests/integration"
  → 202 passed, 0 failed, 0 skipped
npm run check:examples           → exit 0
npm run check:readme-examples    → all 5 snippet(s) matched. ✓
npm run check:claims             → 46 rows validated. ✓
```
Both transaction hashes (`17c8939d8f1d29755692d225ac2fe3f97386260105625fe67864b22386831f29`,
`8a6b1743625d622cb681628eafe1239c4ad7b0f4515b3dbe6d656dba8f0fb95f`) were
re-checked via `getTransaction` on
`https://soroban-testnet.stellar.org`: both returned `"status": "SUCCESS"`.

#### Limits
The record documents a single run on one day (2026-11-27) with throwaway
accounts and one minimal contract fixture (`kv-test`).  The contract was
live at run time; its TTL and long-term state are not tracked by this record.

### 2026-11-27 — fix/harness-check-d (Task 1: rewrite check D so it cannot pass by failing open)

#### Changes
- **`testnet/run.mjs`** — `checkD_rpcRateLimiter` completely rewritten.  Four bugs fixed:
  1. Factory called as `createRpcRateLimiter({ redis, tier })` (wrong signature) —
     now called as `createRpcRateLimiter(endpoint, tier, redis, config?, options?)`
     with a unique endpoint per run (`harness-d-<ts>-<random>`).  Before the fix the
     endpoint resolved to `[object Object]`, `redis` was `undefined`, every request
     threw, and the limiter failed open on all 65 requests (that was the D1 FAIL).
  2. Bucket key built as `rrl:<endpoint>:public:<ip>` — now derived exactly as the
     library does: `rl:${endpoint}:${tier}:${identifier}` (via
     `deriveBucketKey`, mirroring `resolveIdentifier`), and verified with `SCAN`
     on the unique endpoint prefix plus an `EXISTS` assertion so the harness
     proves the limiter really executed the Lua script against Redis.
  3. Mock response lacked `end(body)` — `res.status(429).end(...)` previously threw
     inside the middleware's `try`, triggering fail-open.  The mock now records
     `statusCode` and `endBody`, so every block is asserted to be a real 429 with
     a JSON body.
  4. D2 was a fake pass (it only checked "allowed after `redis.del`", which is
     trivially true when the limiter fails open).  Replaced with a real refill
     test: custom config `maxTokens: 5, refillRate: 5.0, windowSeconds: 60`
     (field names read from `RpcRateLimiterConfig`), 5 allowed + 6th blocked
     with 429, wait 1.2 s, then a request is allowed again.
  - New **D3**: two separately created limiter instances for the same endpoint
    share one Redis bucket (30 requests through each, then the next through
    either instance is blocked).
  - **Fail-open guard**: `console.error` is wrapped for the whole check; if any
    line containing `failing open` is recorded, every D sub-check is marked FAIL
    with `limiter failed open: <first error>` and the recorded message is
    printed once.  Restored in a `finally` block; Redis client closed via
    `quit()` in the same `finally`.
  - Real `public`-tier `maxTokens` is read at runtime from the
    `X-RateLimit-Limit` header the library sets (never hard-coded); the check
    sends `maxTokens + 5` sequential requests and expects exactly `maxTokens`
    allowed and 5 blocked.
  - Unique mock IP per sub-check so buckets do not interfere.
  - Keys created by the check are deleted at the end (plus any stray key with
    the run's unique endpoint prefix, found via `SCAN`).
  - New `--only D` CLI option runs just check D (no Stellar network, no
    contract deployment) for quick Redis-only verification.

#### Why
The first real run (16 PASS, 1 FAIL) failed D1 because of the four bugs above.
D2's PASS was false: the limiter was failing open on every request and letting
everything through, so "allowed after bucket reset" was measuring the fail-open
path, not the limiter.  A limiter that fails open makes a broken setup look
healthy — every request is allowed either way — so the harness now asserts the
bucket exists in Redis and fails loudly if any fail-open message is emitted.

#### Verification
```
npm run lint                     → exit 0
npm run build                    → exit 0
npm run build:testnet            → exit 0
npm test -- --testPathIgnorePatterns="tests/integration" → 202 passed, 0 failed
npm run check:examples           → exit 0
npm run check:readme-examples    → all 5 snippet(s) matched. ✓
npm run check:claims             → 46 rows validated. ✓
npm run testnet:preflight        → exit 0 (all flags verified)

REDIS_URL=redis://localhost:6379 node testnet/run.mjs --only D
  D1 PASS  allowed=60 blocked=5 (public tier, real maxTokens=60);
           all 5 blocks returned status 429 with a body;
           bucket EXISTS=1 for rl:harness-d-<ts>-<rand>:public:10.1.<rand>.<rand>;
           SCAN found the derived key
  D2 PASS  real refill: 5 allowed, 6th blocked (429),
           request allowed again 1.2 s later (refillRate 5 tokens/s)
  D3 PASS  two instances share one bucket: 30 via A + 30 via B (maxTokens=60);
           next request blocked (429); bucket EXISTS=1
  3 passed   0 failed   0 skipped
```

#### Limits
The live D run was against a local Redis 7 (started on localhost:6379 for the
run).  No changes to `src/`.  Full harness runs (A–E against the Stellar
testnet) were not executed in this task; check D was run standalone via
`--only D`.

### 2026-11-27 — fix/harness-check-d (Task 2: print full evidence for check C and the deployment)

#### Changes
- **`testnet/run.mjs`** — check C now prints the full 64-character transaction
  hash for every re-confirmed transaction (previously truncated to 12 chars)
  plus the explorer link
  `https://stellar.expert/explorer/testnet/tx/<hash>` on its own line.  The
  deployment section prints the deployed contract's explorer link
  (`https://stellar.expert/explorer/testnet/contract/<id>`), and the summary
  prints the full contract ID, contract explorer link, and full WASM hash.
  All of these flow through `log()`, so they are included in
  `testnet/last-run.txt`.  No behaviour change otherwise.
- `STELLAR_EXPERT_BASE` constant added for the transaction-link prefix.

#### Why
Truncated hashes and missing links made the recorded evidence unverifiable by
hand; a reviewer could not paste the hash into an explorer.  The full hash,
full WASM hash, and contract/transaction explorer links make every recorded
claim independently checkable.

#### Verification
`npm run lint` / `npm run build` / `npm run build:testnet` → exit 0.  The C
re-confirmation lines only execute on a live testnet run (hashes are emitted by
the CLI in some environments); the change is a print-formatting change verified
by code inspection and the `--only D` run exercising the shared `log()` path.

#### Limits
No live testnet run was executed in this task, so the full-hash lines have not
been observed in real output yet; they will appear in the next full harness
run recorded in `testnet/last-run.txt`.

### 2026-11-27 — fix/harness-check-d (Task 3: unit tests and docs)

#### Changes
- **`testnet/helpers.ts`** — new pure exports:
  - `makeMockReqRes(ip)` — mock request/response builder; the response records
    `statusCode`, `endBody`, and all `setHeader` values, and supports the
    fluent `status().end()` chain the middleware uses.  `isAllowed()` returns
    true iff `next()` was called.
  - `scanForFailOpen(messages)` / `FAIL_OPEN_MARKER` — fail-open detector over
    recorded `console.error` lines.
  - `wrapConsoleError()` — installs a `console.error` recorder and returns
    `restore()`; must be used with try/finally.
  - `deriveBucketKey(endpoint, tier, identifier)` — mirrors the library's
    `rl:${endpoint}:${tier}:${identifier}` key layout.
  - `resolveMaxTokens(tierConfigs, tier, config?)` — mirrors the library's
    `{ ...TIER_CONFIGS[tier], ...config }` merge.
- **`tests/harnessHelpers.test.ts`** — 22 new unit tests: `makeMockReqRes`
  (status recording, fluent chaining, `end`/`json` body capture, header
  recording, per-instance `next` state), `scanForFailOpen` (empty, no marker,
  marker present, first-match priority, messages passthrough),
  `wrapConsoleError` (capture + restore, no forwarding to the wrapped
  original), `deriveBucketKey` (layout and order), `resolveMaxTokens`
  (base, override, unknown tier, override rescue).
- **`docs/testnet.md`** — check D table rows rewritten for D1/D2/D3 (what each
  asserts and the fail-open guard); new "Findings" section documenting the
  first real run's harness mistake and why a limiter which fails open can make
  a broken setup look healthy (hence the Redis `EXISTS` assertion); two new
  troubleshooting rows for fail-open failures.
- **`docs/claims-audit.md`** — live-evidence row L2 updated to reference
  D1–D3.  Every live-evidence row remains `not yet run`; a later part records
  the final run.

#### Why
The mock builder and the fail-open detector are the two pieces of logic that
make check D trustworthy; both needed unit coverage so a regression cannot
silently reintroduce the false pass.  The docs now explain exactly what D
asserts, including the fail-open guard, and record the finding that motivated it.

#### Verification
```
npm run lint                     → exit 0
npm run build                    → exit 0
npm run build:testnet            → exit 0
npm test -- --testPathIgnorePatterns="tests/integration" → 202 passed, 0 failed
npm run check:examples           → exit 0
npm run check:readme-examples    → all 5 snippet(s) matched. ✓
npm run check:claims             → 46 rows validated. ✓
npm run testnet:preflight        → exit 0
REDIS_URL=redis://localhost:6379 node testnet/run.mjs --only D → 3 passed, 0 failed
```

#### Limits
`src/` unchanged.  Live-evidence rows stay `not yet run` until the final
full harness run is recorded by a later part.

#### Changes
- **`tests/integration/redis.test.ts`** — complete rewrite of the six integration
  tests.  Every test now creates its own Redis client in `beforeEach` and closes
  it in `afterEach` via `await redis.quit()` (falls back to `redis.disconnect()`).
  No connection state is shared between tests.
  - "Fails open when Redis is unreachable" and "falls back to L1 when Redis is
    down" now use a fresh `makeDeadRedis()` client pointing at port 19999
    (`lazyConnect:true`, `enableOfflineQueue:false`, `maxRetriesPerRequest:0`)
    instead of disconnecting and reconnecting the shared client.
  - "Serves from L1 without hitting Redis on subsequent reads" no longer calls
    `redis.disconnect()` / `redis.connect()` on the shared client.  It instead
    seeds L1 on a new `ContractCache` that wraps a dead-Redis instance; because
    `set()` always writes L1 regardless of Redis success, `get()` can be verified
    to serve from L1 without any live Redis connection.
  - `uniqueKey()` and `uniqueEndpoint()` generate per-test suffixes so tests
    never interfere with each other or with leftover data.
  - Every `deadRedis` client is closed in the test body with `closeRedis()`.
- **`.github/workflows/ci.yml`** — the integration job now runs the tests twice
  in a row (two separate steps, each with `--runInBand`) so a flaky pass is
  visible in the CI log.  `--runInBand` is included because the tests share a
  Redis server; in-band execution prevents concurrent workers from interleaving
  bucket state across test suites.  `--forceExit` is intentionally absent: the
  tests close their own connections and the process exits cleanly without it.

#### Why
**Root cause:** the test "serves from L1 without hitting Redis on subsequent
reads" called `redis.disconnect()` on the shared `beforeAll` client, then
tried to `redis.connect()` at the end of the test.  By that point ioredis had
already begun reconnecting (its reconnect logic fires automatically after a
disconnect), so the client's internal state was `"connecting"` or `"connected"`,
not `"wait"`.  Calling `connect()` on a client that is not in `"wait"` state
throws `"Redis is already connecting/connected"`.

Additionally, the `deadRedis` clients in two tests were closed with
`await deadRedis.quit().catch(() => {})` but the pending TCP connection attempt
kept a `TickObject` / `StandaloneConnector` timer alive past the test run,
causing "Jest did not exit one second after the test run has completed."

The fix removes all disconnect/reconnect gymnastics from tests that do not need
them and routes every "Redis is unavailable" scenario through a genuinely
unreachable client, which eliminates both the state-collision error and the
connection leak.

#### Verification
Reproduction on `main` before fix:
```
REDIS_URL=redis://localhost:6379 npm run test:integration
  → 1 failed ("Redis is already connecting/connected"), 5 passed
  → "Jest did not exit one second after the test run has completed."
```

After fix:
```
npm run lint                     → exit 0
npm run build                    → exit 0
npm test -- --testPathIgnorePatterns="tests/integration"
  → 180 passed, 0 failed
npm run check:examples           → exit 0
npm run check:readme-examples    → all 5 snippet(s) matched. ✓
npm run check:claims             → 46 rows validated. ✓

REDIS_URL=redis://localhost:6379 npx jest --testPathPattern=tests/integration
  --detectOpenHandles
  → 6 passed, 0 failed, NO open-handle warning, process exits cleanly

Repeated-run stability (10 consecutive runs with --runInBand):
  → 10/10 passed, 0 failed, 0 open-handle warnings
```

#### Limits
The repeated-run test was done locally against Redis 7.0.15.  CI results after
pushing will confirm the same behaviour against the redis:7 service container.
No changes to `src/`; the library code is unchanged.

### 2026-11-27 — fix/harness-cli-flags (Task 1: audit and fix every stellar CLI call)

#### Changes
- **`testnet/run.mjs`** — complete rewrite of all stellar CLI call sites:
  - `keys generate`: removed `--no-fund` (does not exist in 30.0.1; the flag
    is `--fund` and is opt-in; harness funds via Friendbot so neither is used).
  - `keys address` → `keys public-key` (canonical subcommand; `address` is an
    alias and still works, but we use the canonical form for preflight clarity).
  - Added `stellar keys rm --force` calls in a `finally` block so every
    harness-created identity is removed from the CLI's key store after the run
    (or on error/kill).  Key names start with `harness-`.
  - `contract install` → `contract upload` (`install` is deprecated in 30.0.1).
  - `--source` alias for `--source-account` confirmed valid on `upload`, `deploy`,
    and `invoke`; kept as-is.
  - `--id` alias for `--contract-id` confirmed valid on `invoke`; kept.
  - `--network` confirmed valid on all network-touching subcommands; kept.
  - `contract invoke` transaction hash: stellar CLI 30.0.1 does not expose the
    transaction hash through any documented flag (`-v`/`--verbose` = DEBUG log
    events only; `--very-verbose` = TRACE; neither documents a hash in its
    output).  The hash extraction attempt and "best-effort" comment are removed.
    C1's hash re-confirmation is now honestly marked SKIPPED when no hash is
    available from the CLI, with a clear reason in the log.
  - Each CLI call is in its own named function (`stellarKeysGenerate`,
    `stellarKeysAddress`, `stellarKeysRm`, `stellarContractBuild`,
    `stellarContractUpload`, `stellarContractDeploy`, `stellarContractInvoke`).
  - Added `--preflight` mode: runs every subcommand's `--help` offline and
    verifies all required flags are present; exits non-zero with a clear list
    if anything is missing.  Invoked via `npm run testnet:preflight`.
- **`testnet/helpers.ts`** — added pure exports:
  - `argsKeysGenerate`, `argsKeysAddress`, `argsKeysRm`, `argsContractBuild`,
    `argsContractUpload`, `argsContractDeploy`, `argsContractInvoke` — argument
    builders returning the exact argv array for each CLI call.
  - `parseTransactionHash(text)` — extracts a 64-char hex hash from a string,
    or returns null; used by the harness but expected to return null since the
    CLI does not emit a hash.
  - `getPreflightSpecs()` — returns the list of subcommands and required flags
    for the preflight checker.
  - `checkPreflightFlags(helpText, requiredFlags)` — returns missing flags.
- **`package.json`** — added `"testnet:preflight"` script.
- **`tests/harnessHelpers.test.ts`** — added 25 new tests covering: all argument
  builders (verify correct subcommand names and flags, confirm --no-fund absent),
  `parseTransactionHash` (valid, embedded, empty, no match, 63-char, 65-char,
  two hashes, uppercase), `checkPreflightFlags` (all present, some missing, all
  missing, empty required list), `getPreflightSpecs` (subcommand coverage, --force
  on rm, --no-fund absent from generate, --wasm on upload, --wasm-hash on deploy).
- **`docs/testnet.md`** — added "Preflight check" and "Key store hygiene"
  sections; updated commands to show `testnet:preflight` as step 4; added
  preflight failure row to the troubleshooting table.

#### Why
The first real run against the testnet failed immediately because
`stellar keys generate --no-fund` is not a valid flag in 30.0.1 (the flag is
`--fund`, opt-in).  An audit of every other CLI call found that `contract install`
is deprecated (use `contract upload`), and that `--verbose` / `--very-verbose`
does not emit a transaction hash in any documented format.  The hash extraction
was quietly failing (returning null) but the comment still claimed it was
"best-effort" — which was misleading.  The fix makes the harness honest about
what the CLI provides and verifiable offline before every run.

#### Verification
Audit table (stellar 30.0.1):

| Call site | Command as written | Valid 30.0.1 | Correction |
|---|---|---|---|
| `generateAndFundKeypair` | `keys generate --no-fund --network testnet <name>` | **No** | Remove `--no-fund`; no `--network` needed for generate |
| `generateAndFundKeypair` | `keys address <name>` | Yes (alias) | Changed to `keys public-key` (canonical) |
| (new) cleanup | (absent) | N/A | Added `keys rm --force <name>` in finally block |
| `deployContract` | `contract install --wasm … --source … --network …` | Deprecated | Changed to `contract upload` |
| `deployContract` | `contract deploy --wasm-hash … --source … --network …` | Yes | Unchanged |
| `checkB_contractCache` / `checkC_transactionBatcher` | `contract invoke --id … --source … --network … -- fn args` | Yes | Unchanged |
| `invokeAndConfirm` | `--verbose` for hash extraction | No hash in output | Removed; hash re-check marked SKIPPED |

```
npm run lint                    → exit 0
npm run build                   → exit 0
npm run build:testnet           → exit 0
npm run testnet:preflight       → exit 0 (see output below)
npm test -- --testPathIgnorePatterns="tests/integration"
  → 180 passed, 0 failed (25 new tests)
npm run check:examples          → exit 0
npm run check:readme-examples   → all 5 snippet(s) matched. ✓
npm run check:claims            → 46 rows validated. ✓
```

`npm run testnet:preflight` output:
```
══════════════════════════════════════════════════════════════
  soroban-ts-sdk testnet harness — preflight check
══════════════════════════════════════════════════════════════
  stellar CLI: stellar 30.0.1 (f2a7b74175c34585f3b30a1abf42a2d41cbcc390)

  ✓ stellar keys generate: (no extra flags)
  ✓ stellar keys public-key: (no extra flags)
  ✓ stellar keys rm: --force
  ✓ stellar contract build: (no extra flags)
  ✓ stellar contract upload: --wasm, --source, --network
  ✓ stellar contract deploy: --wasm-hash, --source, --network
  ✓ stellar contract invoke: --id, --source, --network

Preflight passed — all flags verified against installed CLI ✓
```

#### Limits
Live end-to-end harness run not executed — requires testnet network access and
funded keypairs; awaiting owner execution.  The preflight passes offline.

### 2026-11-27 — fix/build-output-path (Task 1: restore package build output path and guard in CI)

#### Changes
- **`tsconfig.json`** — restored `"rootDir": "./src"` and `"include": ["src/**/*"]`,
  exactly as before the testnet harness work.  `npm run build` again writes
  `dist/index.js`, `dist/contractCache.js`, etc. at the top of `dist/`.
- **`tsconfig.testnet.json`** — new file extending the main config with
  `"rootDir": "./testnet"`, `"outDir": "./dist-testnet"`, and
  `"include": ["testnet/helpers.ts"]`.  The harness helpers compile independently
  of the package.
- **`.gitignore`** — added `dist-testnet/`.
- **`package.json`** — added `"build:testnet": "tsc -p tsconfig.testnet.json"`;
  changed `"testnet"` script to `"npm run build:testnet && node testnet/run.mjs"`
  so the harness helpers are always up to date before the harness runs; removed
  `"!dist/testnet"` from `"files"` (no longer needed).
- **`testnet/run.mjs`** — updated the import of compiled helpers from
  `dist/testnet/helpers.js` → `dist-testnet/helpers.js`.
- **`docs/testnet.md`** — updated the prerequisites note and the commands example
  to reflect that `npm run testnet` auto-builds the helpers.
- **`.github/workflows/ci.yml`** — added two steps after Build in the
  `build-and-test` job:
  - *Verify package entry point*: imports `./dist/index.js` and asserts that
    `ContractCache`, `RpcRateLimiter`, `TransactionBatcher`, `HorizonEventHandler`,
    and `WasmPipeline` are present; exits 1 if any is missing.
  - *Verify pack contents*: runs `npm pack --dry-run` and greps for
    `dist/index.js`; exits 1 if the line is absent.

#### Why
Part 3a changed `tsconfig.json` to `"rootDir": "."` so that
`testnet/helpers.ts` could be compiled alongside `src/`.  This moved all
output under `dist/src/` and `dist/testnet/`, leaving `dist/index.js` absent.
`package.json` still pointed at `dist/index.js`, so anyone installing the
package got a broken module.  `tsc` exited 0, so CI did not catch it.

The fix compiles the package source and the harness helpers with separate
`tsconfig` files, restoring the flat `dist/` layout the package has always
declared.

#### Verification
Reproduction on `main` before fix:
```
rm -rf dist && npm run build
ls dist/          → src/  testnet/   (dist/index.js absent)
node -e "import('./dist/index.js')..."
  → FAIL: Cannot find module '…/dist/index.js'
```

After fix:
```
npm run lint                  → exit 0
npm run build                 → exit 0
ls dist/          → contractCache.js  horizonEventHandler.js  index.js
                     rpcRateLimiter.js  transactionBatcher.js  wasmPipeline.js
node -e "import('./dist/index.js').then(()=>console.log('ok'))"  → ok
npm run build:testnet         → exit 0  (writes dist-testnet/helpers.js)
npm test -- --testPathIgnorePatterns="tests/integration"
  → 155 passed, 0 failed
npm run check:examples        → exit 0
npm run check:readme-examples → all 5 snippet(s) matched. ✓
npm run check:claims          → 46 rows validated. ✓
npm pack --dry-run            → lists dist/index.js; no dist-testnet or testnet files
```

CI guard (run locally):
```
node -e "import('./dist/index.js').then(m=>{...})"  → entry point ok
npm pack --dry-run 2>&1 | grep "dist/index.js"      → dist/index.js confirmed
```

#### Limits
The `tsconfig.testnet.json` `outDir` (`dist-testnet/`) is local-only and
git-ignored; it is rebuilt automatically by `npm run testnet`.  CI does not
pre-build it because the testnet job requires testnet access and is not part
of the automated CI suite.

### 2026-11-27 — fix/harness-corrections (Task 1: remove foreign contract IDs from committed file)

#### Changes
- **`testnet/run.mjs`** — `assertNotForeignContract` no longer contains a
  hard-coded list of foreign contract IDs.  It now reads an optional
  `FORBIDDEN_CONTRACT_IDS` environment variable (comma-separated list supplied
  by the operator at runtime; never committed).  If set and the deployed ID
  matches any entry, the same `SAFETY STOP` error is thrown.  If not set, it
  prints: `Contract-ID safety check: not configured (set FORBIDDEN_CONTRACT_IDS
  to enable)`.  The function now delegates to `checkForbiddenContractId` from
  `testnet/helpers.ts`, and imports `checkForbiddenContractId` and
  `isTerminalStatus` from `dist/testnet/helpers.js` at startup via a top-level
  dynamic import.
- **`testnet/helpers.ts`** — added two new exports:
  - `checkForbiddenContractId(contractId, env)`: pure function that parses
    `FORBIDDEN_CONTRACT_IDS` from the env map and checks for a match.  Returns a
    discriminated-union result so callers can log and act without coupling to the
    error message.
  - `isTerminalStatus(status)`: pure predicate used by `pollTransaction` (see
    Task 2).
- **`tests/harnessHelpers.test.ts`** — added 13 new tests: 6 for
  `isTerminalStatus` (SUCCESS true, FAILED true, NOT_FOUND false, PENDING false,
  undefined false, unrecognised false) and 7 for `checkForbiddenContractId`
  (variable unset, empty string, whitespace-only, no match, exact match, match
  with extra whitespace, prefix non-match).  All fake IDs in the test file are
  generated locally (56-char strings starting with `C`) with no connection to any
  real deployed contract.
- **`docs/testnet.md`** — added "Contract ID safety check" section at the top;
  updated the commands example to show `FORBIDDEN_CONTRACT_IDS`; updated the
  troubleshooting table row to reflect the new error message.

#### Why
Part 3a merged four real foreign contract IDs into `testnet/run.mjs`.  Those IDs
belong to other projects and must not appear in this repo.  The fix moves the list
out of the committed file entirely.

The old IDs remain in earlier commits in git history; they are not rewritten.

#### Verification
```
grep -rnE "\bC[A-Z2-7]{55}\b" --exclude-dir=node_modules --exclude-dir=target \
  --exclude-dir=.git .
```
Hits: `CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM` in
`examples/contract-cache.ts`, `README.md`, and six contract test-snapshot files
(well-known Soroban SDK placeholder, not a foreign deployed ID); and three fake
IDs (`CAAA…AAA`, `CBBB…BBB`, `CDDD…DDD`) in `tests/harnessHelpers.test.ts`.
None of the four foreign IDs from Part 3a appear in the working tree.

```
npm run lint                 → exit 0
npm run build                → exit 0
npm test -- --testPathIgnorePatterns="tests/integration"
  → 155 passed, 0 failed
npm run check:examples       → exit 0
npm run check:readme-examples → all 5 snippet(s) matched. ✓
npm run check:claims         → 46 rows validated. ✓
```

#### Limits
The old IDs remain in git history (earlier commits on the merged `feat/testnet-harness`
branch).  Git history is not rewritten.

---

### 2026-11-27 — fix/harness-corrections (Task 2: fix pollTransaction treating NOT_FOUND as terminal)

#### Changes
- **`testnet/helpers.ts`** — added `isTerminalStatus(status)`: returns `true`
  only for `"SUCCESS"` and `"FAILED"`.  `"NOT_FOUND"`, `"PENDING"`, `undefined`,
  and any unrecognised string all return `false`.
- **`testnet/run.mjs`** — `pollTransaction` now uses `isTerminalStatus` instead
  of an inline string comparison.  `NOT_FOUND` is no longer treated as a terminal
  state; the loop continues polling until `SUCCESS` or `FAILED` is received, or
  the deadline expires.  On timeout, the error message now includes the last
  status seen (e.g. `last status: NOT_FOUND`).  The variable `lastStatus` is
  tracked across iterations.  RPC errors still propagate immediately (no
  `catch { continue }`).
- Caller at line ~561 (check C1 hash re-confirmation) already only acts on
  `tx.status === "SUCCESS"` and treats anything else as a failure — no change
  needed; `pollTransaction` now guarantees it never returns a `NOT_FOUND` result.

#### Why
On Stellar RPC, `NOT_FOUND` immediately after submission means the node has not
yet indexed the transaction in a ledger.  Treating it as terminal caused a valid
transaction to be reported as a false timeout or false failure.  Only `SUCCESS`
and `FAILED` are permanent outcomes.

#### Verification
```
npm run lint                 → exit 0
npm run build                → exit 0
npm test -- --testPathIgnorePatterns="tests/integration"
  → 155 passed, 0 failed
npm run check:examples       → exit 0
npm run check:readme-examples → all 5 snippet(s) matched. ✓
npm run check:claims         → 46 rows validated. ✓
```
Live end-to-end harness run: not run — requires testnet access and a funded
deployer key; awaiting owner execution.

#### Limits
The polling interval is fixed at 2 s; a very long indexing delay could still
exhaust the timeout.  The timeout message now names the last status to aid
diagnosis.

### 2026-11-27 — feat/testnet-harness (Task 1: kv-test Soroban contract)

#### Changes
- **`testnet/contract/`**: New Cargo workspace (separate from the npm package).
  - `kv-test` crate: minimal Soroban contract with `set(key, value)`,
    `get(key) → Option<u64>`, and `increment(key) → u64`. Persistent storage;
    TTL extended on every write (17 280 ledgers ≈ 24 h). No auth — documented
    as a test fixture only.
  - `rust-toolchain.toml`: pins `stable` channel with `wasm32v1-none` target,
    `rustfmt`, and `clippy`.
  - `Cargo.lock` committed with `ed25519-dalek` pinned to `2.2.0`.
  - 7 unit tests via `soroban-sdk` testutils: set/get, missing key, increment
    from zero, increment across multiple calls, increment builds on set,
    overwrite with set, independent keys.
- **Dependency conflict resolved**: `soroban-env-host 22.1.3` declares
  `ed25519-dalek = ">=2.0.0"` but was written against the rand_core 0.6 API
  of version 2.x. Without intervention Cargo resolves to 3.0.0, whose
  `SigningKey::generate` takes a rand_core 0.10 `CryptoRng`, which
  `ChaCha20Rng` (rand_core 0.6) does not satisfy. Fix: `Cargo.lock` pins
  `ed25519-dalek` to `2.2.0` via `cargo update ed25519-dalek@3.0.0 --precise
  2.2.0`. Explanation written in `testnet/contract/Cargo.toml`.
- **`.gitignore`**: Added `testnet/last-run.txt` and `testnet/contract/target/`.
- **`.github/workflows/ci.yml`**: Added `contract` job (fmt, clippy, test,
  build) using `dtolnay/rust-toolchain@stable`.

#### Why
Part 3a requires a contract owned exclusively by this repo; no foreign contract
ID may be used. This minimal KV fixture is the smallest contract that exercises
all three check types (read, write, increment).

#### Verification
```
cargo fmt --all -- --check   → exit 0  (in testnet/contract/)
cargo clippy --all-targets -- -D warnings → exit 0
cargo test --locked          → 7 passed, 0 failed
stellar contract build       → kv_test.wasm 1401 bytes, wasm hash printed
npm run lint                 → exit 0
npm run build                → exit 0
npm test -- --testPathIgnorePatterns="tests/integration" → 128 passed
npm run check:examples       → exit 0
npm run check:readme-examples → all 5 snippet(s) matched. ✓
npm run check:claims         → 46 rows validated. test-backed: 45 code-only: 1 ✓
```

#### Limits
- Contract has no auth. Intentional — it is a test fixture.
- The `--precise` pin only applies while the Cargo.lock is respected; `cargo
  update` without `--locked` could re-introduce 3.0.0 on a future run.
- WASM build requires the `wasm32v1-none` target; not in a default Rust install.

---

### 2026-11-27 — feat/testnet-harness (Task 2: testnet harness script)

#### Changes
- **`testnet/run.mjs`**: Node ESM harness, runnable with `npm run testnet`.
  - Prerequisite check: Node ≥ 20, stellar CLI present, WASM built (builds if
    missing).
  - Generates fresh throwaway keypairs via `stellar keys generate --no-fund`
    and funds them through Friendbot. Keys are never written to disk or printed.
  - Deploys a fresh kv-test contract instance per run via `stellar contract
    install` + `stellar contract deploy`. Prints real WASM hash and contract ID.
  - Contract ID safety check: refuses to proceed if the deployed ID matches any
    known foreign contract (IDs checked at runtime only; not committed).
  - Check A (WasmPipeline): SHA-256 match, non-WASM rejection, sandbox path
    rejection.
  - Check B (ContractCache): single-fetch for two reads, re-read after
    `cache.delete()`, missing key returns null.
  - Check C (TransactionBatcher): 2 valid + 1 invalid task; valid succeed,
    invalid fails independently; on-chain counters verified.
  - Check D (RpcRateLimiter): requires `REDIS_URL`; fires 65 requests against
    60-token bucket; asserts 60 allowed / 5 blocked; bucket reset.
  - Check E (HorizonEventHandler): local only; valid, wrong sig, duplicate,
    old timestamp, future timestamp, missing sig.
  - Polling uses raw JSON-RPC `getTransaction` (not SDK); errors are propagated,
    never swallowed in a `catch { continue }`.
  - Summary table printed; full output written to `testnet/last-run.txt`
    (git-ignored).
  - Exits non-zero if any check fails; skipped checks are never counted as pass.
- **`testnet/helpers.ts`**: Pure helper functions (`buildSummaryTable`,
  `formatSummaryTable`, `shouldSkipCheck`) extracted for unit testing.
- **`package.json`**: Added `"testnet": "node testnet/run.mjs"` script.
  Added `"!dist/testnet"` to `files` to keep test helpers out of the published
  package.
- **`tsconfig.json`**: `rootDir` widened to `.` and `testnet/helpers.ts` added
  to `include` so the helpers compile and are importable from tests.

#### Why
The harness fulfils the requirement that anyone can run a live check with one
command. It fails loudly on every problem rather than masking errors.

#### Verification
```
node --input-type=module --check < testnet/run.mjs → exit 0
npm run lint                 → exit 0
npm run build                → exit 0
npm test -- --testPathIgnorePatterns="tests/integration" → 142 passed (14 new)
npm run check:examples       → exit 0
npm run check:readme-examples → all 5 snippet(s) matched. ✓
npm run check:claims         → 46 rows validated. ✓
```
Live run: not yet run — awaiting owner execution.

#### Limits
- `stellar contract invoke` does not expose the transaction hash in its stdout;
  the `--verbose` stderr line is searched as a best-effort fallback. Check C3
  verifies on-chain state directly.
- Check D simulates window refill by deleting the Redis key; real window expiry
  would require waiting 60 s.

---

### 2026-11-27 — feat/testnet-harness (Task 4: docs, unit tests, claims-audit update)

#### Changes
- **`docs/testnet.md`**: New document. Describes each check, prerequisites
  (stellar CLI, Rust target, Node, optional Redis), exact commands, expected
  output format, failure meanings, and what the harness does NOT cover.
- **`tests/harnessHelpers.test.ts`**: 14 unit tests for `buildSummaryTable`,
  `formatSummaryTable`, and `shouldSkipCheck` from `testnet/helpers.ts`. No
  network or file I/O.
- **`docs/claims-audit.md`**: Live evidence rows L1–L5 now reference
  `docs/testnet.md` and name the specific harness check that will produce each
  piece of evidence. Status remains `not yet run`.

#### Why
Tests give a regression safety net for the pure helper logic. The docs give the
owner everything needed to run the harness without reading the script source.

#### Verification
```
npm run lint                 → exit 0
npm run build                → exit 0
npm test -- --testPathIgnorePatterns="tests/integration" → 142 passed
npm run check:examples       → exit 0
npm run check:readme-examples → all 5 snippet(s) matched. ✓
npm run check:claims         → 46 rows validated. ✓
```

#### Limits
Harness helper unit tests cover only the pure functions. The check functions
themselves (A–E) are integration-tested only via a live run.

### 2026-11-27 — docs/honest-docs-and-claims (Task 5: SECURITY.md and CONTRIBUTING)

#### Changes
- **SECURITY.md**: Fully rewritten.
  - Vulnerability reporting now points to a GitHub private security advisory link
    instead of a vague "email the maintainer" instruction.
  - Added plain "Not audited" section.
  - Added "What is and is not verified" section pointing to `docs/claims-audit.md`.
  - `horizonEventHandler` section rewritten to match the accurate description from
    Task 3: names the two accepted signature headers, states the 300 s / 60 s rules,
    clarifies Horizon does not send webhooks.
  - `wasmPipeline` section now links to the live-evidence row for the network hash claim.
  - Removed informal phrasing; kept all substantive module notes.
- **CONTRIBUTING.md**: Was rewritten in Task 2. Verified it contains all required
  scripts: `check:examples`, `check:readme-examples`, `check:claims`, and the Redis
  integration test command (`REDIS_URL=redis://localhost:6379 npm run test:integration`).
  No "production-ready" language. Node version is "20 or 22".

#### Why
- The old reporting instruction said "email the maintainer directly" with no address —
  useless to anyone who finds the file. A GitHub advisory link is concrete.
- The `horizonEventHandler` SECURITY.md section still had the old inaccurate description
  after Task 3 updated the other files.
- The "Not audited" statement was at the bottom of the file; moving it near the top
  makes it easier to find.

#### Verification
```
npm run lint       → exit 0
npm run build      → exit 0
npm test -- --testPathIgnorePatterns="tests/integration" → 128 passed
npm run check:examples     → exit 0
npm run check:readme-examples → all 5 snippet(s) matched. ✓
npm run check:claims → 46 rows validated. test-backed: 45  code-only: 1 ✓
```

#### Limits
The GitHub advisory link targets the actual repo. Its availability was not verified
in this environment.

---

### 2026-11-27 — docs/honest-docs-and-claims (Task 4: Claims audit)

#### Changes
- Created `docs/claims-audit.md` with 46 rows in the main claim table and 6 rows in
  the live-evidence table.
  - 45 rows: `test-backed` (each names a real test file and test title)
  - 1 row: `code-only` (Redis Cluster Lua atomicity note in SECURITY.md — cannot be
    unit-tested without a Cluster setup)
  - 0 rows: `not verified`
- Added 6 `RedisIdempotencyStore` unit tests to `tests/horizonEventHandler.test.ts`
  (using a minimal mock Redis), promoting claim #35 from `code-only` to `test-backed`.
  Tests cover: `hasAndMark` returns false on first call, returns true on duplicate,
  `has()` before and after `mark()`, NX semantics (no overwrite), custom key prefix.
- Created `scripts/check-claims.mjs`: reads the claim table, validates each
  `test-backed` row's named file exists in `tests/` and the leaf test title appears
  in that file, reports counts by status. Exits non-zero on any failure.
- Added `check:claims` npm script.
- Added `check:claims` step to the `build-and-test` CI job after `check:readme-examples`.

#### Why
Surfaced the gap in `RedisIdempotencyStore` test coverage (SET NX EX behaviour). The
audit document gives a single place to track what is and isn't verified so the state
is honest to both contributors and consumers.

#### Verification
```
node scripts/check-claims.mjs →
  check-claims: 46 rows validated.
  test-backed: 45  code-only: 1  not-verified: 0 ✓

npm run lint       → exit 0
npm run build      → exit 0
npm test -- --testPathIgnorePatterns="tests/integration" → 128 passed (122 + 6 new)
npm run check:examples     → exit 0
npm run check:readme-examples → all 5 snippet(s) matched. ✓
npm run check:claims → 46 rows validated. test-backed: 45  code-only: 1 ✓
```

#### Limits
- Claim #46 (Redis Cluster Lua atomicity): `code-only`. Testing would require a real
  Redis Cluster; see SECURITY.md note.
- Live-evidence table: all 6 rows marked `not yet run`; a later part will fill these.

---

### 2026-11-27 — docs/honest-docs-and-claims (Task 3: Fix the Horizon handler description)

#### Changes
- **README** `### Horizon Event Handler` section: replaced the former description
  ("Process Stellar Horizon payment, ledger, and contract events with idempotency")
  with an accurate description of what the handler actually does: verifies HMAC-SHA256
  in `x-stellar-signature`, rejects payloads outside the replay window, deduplicates
  by event ID, and explicitly notes that Horizon does not send webhooks.
- **src/horizonEventHandler.ts** module header (started in Task 2): reflects the same
  accurate framing — relay service, `x-stellar-signature` / `x-signature-sha256` header
  names, 300 s default window, 60 s future clock-skew guard. No third-party service
  names cited as integrations.
- **SECURITY.md** `horizonEventHandler` section: rewritten to match the code — names
  the two accepted signature headers, states the 300 s / 60 s timestamp rules, clarifies
  that Horizon does not send webhooks, and notes the relay contract.

#### Why
The old description implied Horizon itself sends webhook callbacks ("Horizon streaming
events", "Horizon webhook callbacks via third-party services"). Horizon uses SSE; the
handler is for HMAC-signed HTTP callbacks from a relay that you operate. The description
was wrong in the README, module header, and SECURITY.md.

#### Verification
```
npm run lint       → exit 0
npm run build      → exit 0
npm test -- --testPathIgnorePatterns="tests/integration" → 122 passed
npm run check:examples     → exit 0
npm run check:readme-examples → all 5 snippet(s) matched. ✓
```
Signature header names verified in source: `src/horizonEventHandler.ts` line ~300:
  `req.headers["x-stellar-signature"] ?? req.headers["x-signature-sha256"]`
Default `maxAgeSeconds`: 300 s (`config.maxAgeSeconds ?? 300`)
Future-timestamp guard: 60 s (`age < -60`)

#### Limits
No code behaviour was changed. The examples use `process.env['HORIZON_WEBHOOK_SECRET']`
as the secret; the name of that env var is a placeholder, not a protocol requirement.

---

### 2026-11-27 — docs/honest-docs-and-claims (Task 2: Remove overclaims and fix naming)

#### Changes
- **README**: Added a "Names" section at the top (GitHub repo vs npm package vs import).
- **README**: Install section rewritten — `soroban-ts-sdk` is not on npm (confirmed
  404 from `npm view soroban-ts-sdk`; checked 2026-11-27). Instructions now show
  GitHub install; a commented-out `npm install soroban-ts-sdk` line is included for
  when it is eventually published.
- **README**: Added SDK version note: tested with `@stellar/stellar-sdk@13.1.0`;
  peer dependency range `>=12.0.0`; older and newer versions untested.
- **README**: Node version note: tested on Node 20.x and 22.x; Node 20+ required.
- **README**: Removed "well-tested, composable" from the description paragraph;
  replaced with "tested TypeScript modules".
- **README**: `horizonEventHandler` table description changed from "Secure, idempotent
  handler for Horizon streaming events" to "HMAC-verified handler for relay-delivered
  Horizon event callbacks" (Task 3 work starts here; full rewrite in Task 3).
- **README**: Development section expanded with integration test command.
- **CONTRIBUTING.md**: Rewritten — removed "production-ready" sentence; corrected
  all npm scripts to real names; added `check:examples`, `check:readme-examples`,
  `check:claims`; added Redis integration test command; removed incorrect claim
  about ESLint; updated Node version to "20 or 22".
- **src/horizonEventHandler.ts**: Module header rewritten — removed "streaming events"
  and "webhook callbacks via third-party services"; now accurately describes what it
  does (HMAC-signed HTTP callbacks from a relay, signature header names, timestamp
  rules, replay window). Full Task 3 rewrite in Task 3.

#### Why
- npm 404 makes the `npm install soroban-ts-sdk` instruction wrong for any reader.
- "well-tested, composable" are not measurable claims tied to anything in the code.
- "streaming events" and "webhook callbacks" misrepresent how Horizon and the handler
  actually work.
- Node and SDK version claims were vague; pinning to what CI tests is accurate.

#### Verification
```
npm view soroban-ts-sdk → npm error 404 Not Found
npm run lint       → exit 0
npm run build      → exit 0
npm test -- --testPathIgnorePatterns="tests/integration" → 122 passed
npm run check:examples     → exit 0
npm run check:readme-examples → all 5 snippet(s) matched. ✓
```

#### Limits
- Full Horizon handler description rewrite deferred to Task 3.
- SECURITY.md naming and description updates deferred to Task 5.
- npm publish status: 404 as of 2026-11-27; not verified on alternative registries.

---

### 2026-11-27 — docs/honest-docs-and-claims (Task 1: One changelog)

#### Changes
- Merged the factual history from `EMMY_CHANGELOG.md` into `CHANGELOG.md` under a
  new section `## Development history (merged from a former second changelog)`.
  Three dated entries (2026-09-19) preserved with their technical content; wording
  about an external review program and resubmission audit removed.
- Deleted `EMMY_CHANGELOG.md` with `git rm`.
- No other files reference `EMMY_CHANGELOG.md` (confirmed by `grep -rn EMMY_CHANGELOG`).
- Verified the `[0.1.0]` link at the bottom of `CHANGELOG.md` is well-formed
  (`https://github.com/eogenyi23-creator/typescript-backend-utils/releases/tag/v0.1.0`).

#### Why
Two changelogs create conflicting records. The second file contained wording tied to
an external process that is not part of the codebase's history.

#### Verification
```
git rm EMMY_CHANGELOG.md  → rm 'EMMY_CHANGELOG.md'
grep -rn EMMY_CHANGELOG . (excluding node_modules) → no results
[0.1.0] link: https://github.com/eogenyi23-creator/typescript-backend-utils/releases/tag/v0.1.0
  — well-formed URL, no trailing /** fragment
```

#### Limits
The [0.1.0] link points to a release tag; the tag's existence on GitHub is not
verified in this environment.

---

### 2026-11-27 — fix/verify-and-readme (Task 4: Test against real Redis in CI)

#### Changes
- Created `tests/integration/redis.test.ts` with 6 integration tests for
  `rpcRateLimiter` and `contractCache`, selected by the `REDIS_URL` env var and
  skipped (with a clear message) when it is not set.
  - `rpcRateLimiter` (3 tests): token bucket really limits under concurrent callers;
    two independent limiter instances share one Redis bucket; fails open when Redis
    is unreachable.
  - `contractCache` (3 tests): writes to Redis and back-fills L1 on a fresh cache
    instance; serves from L1 without hitting Redis on subsequent reads; falls back
    to L1 when Redis is down.
- Added npm script `test:integration` (`jest --testPathPattern=tests/integration`).
- Updated `.github/workflows/ci.yml`:
  - Existing `build-and-test` job now excludes `tests/integration` from `npm test`
    and `test:coverage` via `--testPathIgnorePatterns`.
  - New `integration-tests` job starts a `redis:7` service container, sets
    `REDIS_URL=redis://localhost:6379`, and runs `npm run test:integration`.
    The existing unit-test job is fully independent of Redis.

#### Why
The rate limiter and cache claim atomic Redis behaviour that cannot be exercised
with a mock (Lua script race conditions, cross-instance bucket sharing, graceful
degradation). Integration tests against a live Redis verify these guarantees.

#### Verification
```
npm run test:integration  (no REDIS_URL set) →
  Test Suites: 1 skipped
  Tests:       6 skipped, 6 total  — skips cleanly with descriptive label

npm test -- --testPathIgnorePatterns="tests/integration" →
  122 passed, 5 suites

Redis not available in this environment.
Integration tests were not executed locally; CI run against redis:7 service
container is required. See .github/workflows/ci.yml integration-tests job.
```

#### Limits
- Integration tests not executed locally (no Redis in this dev environment).
- Relies on CI redis:7 service container for real execution.
- `RedisIdempotencyStore.hasAndMark()` duplicate-detection path (lines 150-191
  of horizonEventHandler.ts) is not covered by integration tests in this task;
  it requires a Redis-backed idempotency test which would fit in a separate
  horizonEventHandler integration test file.

---

### 2026-11-27 — fix/verify-and-readme (Task 3: Close real test gaps)

#### Changes
- Added 23 new tests across four modules (99 → 122 total).
- `transactionBatcher.test.ts`: added `submitWithResults helper` and `error edge cases`
  groups (5 new tests): typed bucket split, AbortSignal forwarding, non-Error rejection
  wrapping, mid-sleep abort, pre-aborted signal before batch starts.
- `rpcRateLimiter.test.ts`: added `trustProxy and IP resolution` and `RpcRateLimiter class`
  groups (7 new tests): X-Forwarded-For string/array/comma-list parsing, socket.remoteAddress
  fallback, 'unknown' fallback, `RpcRateLimiter.create()` + `middleware()` OO interface.
- `horizonEventHandler.test.ts`: added `invalid request body`, `HorizonEventQueue`, and
  `HorizonEventHandler class` groups (5 new tests): malformed JSON 400, missing `data` field
  400, array `data` field 400, `queue.peek()`, `HorizonEventHandler.create()` + `middleware()`.
- `wasmPipeline.test.ts`: added `WasmPipeline class` group (6 new tests): `process()`,
  `validate()` on valid/invalid/too-small files, path traversal, missing file.

#### Why
Uncovered paths from baseline that matter for correctness or security:
- `trustProxy` path: bypasses IP spoofing protection if the wrong code is used
- `resolveIdentifier` socket fallback: would have silently used 'unknown' for all requests
- `RpcRateLimiter` OO interface: 0% covered despite being the documented API
- `HorizonEventHandler` OO interface: 0% covered despite being the documented API
- Invalid JSON body path: could mask content-type bugs
- `validateHorizonPayload` data-field checks: incorrect data would skip the validator
- `WasmPipeline.validate()`: the safety guard before expensive contract uploads — entirely untested
- `submitWithResults`: the main typed helper — not directly tested
- Abort mid-backoff: could leave tasks stuck in retry loops after cancellation

#### Verification
```
npm test → 122 passed, 5 suites (was 99)

Coverage before → after:
  All files:              76.5% → 87.55% stmts,  65.47% → 77.97% branch
  contractCache.ts:       86.5% → 86.5%  stmts,  83.87% → 83.87% branch  (no new tests added)
  horizonEventHandler.ts: 72.04% → 80.64% stmts, 67.39% → 76.08% branch
  rpcRateLimiter.ts:      78.78% → 100%   stmts,  41.66% → 91.66% branch
  transactionBatcher.ts:  66.66% → 86.66% stmts,  36.36% → 63.63% branch
  wasmPipeline.ts:        74.03% → 92.3%  stmts,  53.84% → 73.07% branch
```

#### Limits
- `RedisIdempotencyStore` (lines 150–191) and its `hasAndMark` duplicate-detection path
  remain untested without a live Redis; those are covered in Task 4 integration tests.
- `transactionBatcher.ts` lines 93-94 (`sleep()` pre-abort via pre-set signal) remain at
  partial coverage — the test covers the batch-level abort, not the helper function branch
  directly (the branch is covered indirectly through the existing abort tests).

---

### 2026-11-27 — fix/verify-and-readme (Task 2: Make every README example compile against the real API)

#### Changes
- Created `examples/` with one file per module (`contract-cache.ts`, `rpc-rate-limiter.ts`,
  `transaction-batcher.ts`, `horizon-event-handler.ts`, `wasm-pipeline.ts`).
- Added `tsconfig.examples.json` with a `paths` alias so examples import from
  `soroban-ts-sdk` exactly as a consumer would, resolved to `./src/index.ts` during
  type-checking.
- Added npm scripts: `check:examples` (`tsc --project tsconfig.examples.json`),
  `check:readme-examples` (`node scripts/check-readme-examples.mjs`),
  `test:coverage`, `test:integration`.
- Added `scripts/check-readme-examples.mjs`: reads `<!-- example: <name> -->` markers in
  the README and asserts each following fenced TypeScript block appears verbatim in
  `examples/<name>.ts`. Fails if no markers are found, an example file is missing,
  or the snippet is not found.
- Updated `.github/workflows/ci.yml` to run `check:examples`, `check:readme-examples`,
  and `test:coverage` after the build step.
- Rewrote the five README Quick Start snippets to match the real exported API.

#### Why (errors in the original README)
1. `SorobanRpc.Server` / `SorobanRpc.Durability` — `SorobanRpc` is not exported by
   `@stellar/stellar-sdk` v13.x. The correct namespace is `rpc`.
2. `new Address(userAddress)` — `Address` was used without being imported.
3. `cache.getOrFetch(contractId, 'balance', [new Address(...)], (key) => ...)` — wrong
   call signature. The real signature is `getOrFetch(key: ContractStateKey, fetch: () =>
   Promise<SorobanEntryResult<T>>)`: two arguments, not four.
4. `RpcRateLimiter.create('soroban-rpc', redis, { maxTokens, refillRate, windowSeconds })` —
   the third argument is a tier string (`'public'` | `'authenticated'`), not a config
   object. Config overrides go in the fourth argument.
5. `batcher.submit(txEnvelopes, fn)` — `submit` does not exist. The method is
   `submitWithResults(tasks)` where `tasks` is an array of `() => Promise<T>` functions,
   not raw transaction envelopes.

#### Verification
```
npm run check:examples      → exit 0 (5 files type-checked with tsc --noEmit)
npm run check:readme-examples → all 5 snippet(s) matched. ✓
npm run lint                → exit 0
npm run build               → exit 0
npm test                    → 99 tests, 5 suites, all passing
```

#### Limits
Examples are type-checked only (`--noEmit`). They do not run against a real Stellar
network or Redis instance. `wasm-pipeline.ts` is not executed (no `.wasm` file present).

---

### 2026-11-27 — fix/verify-and-readme (Task 1: Baseline audit)

#### Changes
- No code changes. Recorded exact baseline state before any modifications.

#### Why
Step 0 audit to confirm whether anything fails before touching the repo.

#### Verification
```
Node v24.22.2, npm 11.19.1

npm run lint   → exit 0  (tsc --noEmit, no errors)
npm run build  → exit 0
npm test -- --coverage → 5 suites, 99 tests, 0 failures

Coverage:
  contractCache.ts       86.5% stmts  83.87% branch
  horizonEventHandler.ts 72.04% stmts 67.39% branch
  rpcRateLimiter.ts      78.78% stmts 41.66% branch
  transactionBatcher.ts  66.66% stmts 36.36% branch
  wasmPipeline.ts        74.03% stmts 53.84% branch
  All files              76.5%  stmts 65.47% branch
```

#### Limits
No failures at baseline. All 99 tests pass on Node v24.22.2.

---

### Changed
- Renamed package from `typescript-backend-utils` to `soroban-ts-sdk` to clearly
  reflect the package's Soroban/Stellar focus

---

## [0.1.0] — 2026-01-15

### Added

#### `contractCache` — Ledger-sequence-aware contract state cache
- Two-tier LRU + Redis cache keyed by `contractId` + `storageKey`
- Expiry driven by Soroban's on-chain `liveUntilLedgerSeq` rather than
  wall-clock guesses
- Distinguishes persistent (archived) vs temporary (deleted) entries on expiry
- Returns `ArchivedEntryResult` for persistent entries so callers know to
  submit `RestoreFootprintOperation` before retrying
- `LedgerSequenceTracker`: polls `getLatestLedger` at most once per 4 s,
  coalesces concurrent callers onto one request
- Cache stampede prevention via per-key in-flight deduplication
- Graceful Redis degradation: L1 serves reads when Redis is unavailable

#### `rpcRateLimiter` — Token-bucket rate limiter for Stellar RPC / Horizon
- Atomic token bucket via Redis Lua script (no race conditions)
- Two built-in tiers: `public` (60 req/min), `authenticated` (300 req/min)
- Custom tier config support
- Fails open on Redis outage — requests pass through rather than hard-failing
- Sets `X-RateLimit-*` headers on every response
- `trustProxy` option for `X-Forwarded-For` support behind reverse proxies
- Framework-agnostic middleware interface (Express / Hono / Fastify)

#### `transactionBatcher` — Concurrent Soroban transaction submission
- Configurable `maxConcurrency` and `batchSize`
- Exponential backoff with full jitter (thundering-herd prevention)
- `AbortSignal` support for cancellation
- `submitWithResults()` helper returning typed `{ fulfilled, rejected }` split
- Per-task attempt tracking; completed records flushed to free memory

#### `horizonEventHandler` — Secure Horizon streaming event handler
- Constant-time HMAC-SHA256 signature verification (timing-safe)
- Replay attack prevention via configurable timestamp window (default 300 s)
- In-memory idempotency store (`HorizonIdempotencyStore`) for single-instance use
- Redis-backed idempotency store (`RedisIdempotencyStore`) using atomic `SET NX EX`
- Immediate 202 Accepted + async event queue offload
- Typed Stellar event payload (`payment`, `account_credited`, `contract_event`, etc.)

#### `wasmPipeline` — WASM validation and hash pipeline
- Streaming SHA-256 (matching `stellar contract install` wasm-hash output)
- WebAssembly magic-byte validation (`\0asm` = `0x00 0x61 0x73 0x6d`)
- Directory traversal prevention via sandbox path isolation
- Manifest JSON output: hash, size, chunk info, `completedAt`
- `WasmPipeline.validate()` throws before processing invalid files — prevents
  wasting ledger fees on a guaranteed-to-fail contract upload

### Tests
- Full Jest test suite for all 5 modules
- Mock Redis, mock Soroban RPC responses, tmp-directory WASM fixtures
- LRU eviction, ledger expiry mid-session, stampede prevention,
  Redis degradation, HMAC timing safety, path traversal, abort signal handling

---

## Development history (merged from a former second changelog)

The entries below were originally recorded in a separate file. They are reproduced
here with their original dates; wording about external review programs has been
removed, and only the factual technical content is kept.

---

### 2026-09-19 — Scope audit

**Finding:** All five modules address Stellar/Soroban-specific problems:

- `contractCache`: handles Soroban's `liveUntilLedgerSeq` TTL model, persistent vs
  temporary expiry, and `RestoreFootprintOperation` signalling.
- `rpcRateLimiter`: per-endpoint, per-IP token-bucket limiting with Redis for Stellar
  RPC and Horizon rate limits.
- `transactionBatcher`: individual Soroban transaction submission with backoff for
  `txInsufficientFee` errors.
- `horizonEventHandler`: HMAC verification and replay protection for HMAC-signed HTTP
  callbacks that deliver Horizon event data.
- `wasmPipeline`: SHA-256 hash and magic-byte validation before `stellar contract install`.

The repo name `typescript-backend-utils` is kept as-is to avoid breaking existing URLs;
the npm package is named `soroban-ts-sdk` and documentation foregrounds the Soroban focus.

---

### 2026-09-19 — Branch: feat/changelog

**What changed:** Added `CHANGELOG.md` following Keep a Changelog format; documents
all features shipped in v0.1.0 for all five modules; creates `[Unreleased]` section.

**Why:** The package was missing a changelog.

---

### 2026-09-19 — Branches: fix/ci-run-tests, feat/publish-workflow, feat/v0.1.0-tag

**What changed:**
- `fix/ci-run-tests`: added `cache: "npm"` to the CI `setup-node` step.
- `feat/publish-workflow`: added `.github/workflows/publish.yml` — triggers on `v*.*.*`
  tags, installs, builds, then publishes to npm using `NPM_TOKEN` secret.
- `feat/v0.1.0-tag`: fixed broken `[0.1.0]` link in `CHANGELOG.md` (had a trailing
  `/**` making it an invalid URL).

**Why:** CI was missing npm caching. The publish workflow enables automated releases.
The CHANGELOG link was malformed.

---

[Unreleased]: https://github.com/eogenyi23-creator/typescript-backend-utils/compare/v0.1.0...HEAD
[0.1.0]: https://github.com/eogenyi23-creator/typescript-backend-utils/releases/tag/v0.1.0
