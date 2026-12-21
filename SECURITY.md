# Security Policy

## Supported versions

Security fixes are applied to the latest version on the `main` branch.

| Version | Supported |
|---------|-----------|
| latest (main) | ✅ |

## Reporting a vulnerability

**Do not report security vulnerabilities through public GitHub issues.**

Open a [GitHub private security advisory](https://github.com/eogenyi23-creator/typescript-backend-utils/security/advisories/new) for this repository. You should receive a response within 48 hours. If the issue is confirmed, a patch will be released as soon as possible.

### What to include

- A description of the vulnerability and its potential impact
- Steps to reproduce or a proof of concept
- The affected module(s) and version(s)
- Any suggested mitigations

## Not audited

This library has not undergone a formal security audit. It is not formally verified against any security standard. See [`docs/claims-audit.md`](docs/claims-audit.md) for a table of what is and is not verified by code and tests.

## What is and is not verified

[`docs/claims-audit.md`](docs/claims-audit.md) contains a row-by-row mapping of every factual claim in the README, module headers, and this file to the implementing code and the test that exercises it. Status is `test-backed`, `code-only`, or `not verified`. The live-evidence table in that file records the real run date and result for each claim.

## Security considerations by module

### `contractCache`

- Cache keys are serialised contract IDs and storage keys. Ensure contract IDs come
  from trusted sources.
- Redis connections should use TLS (`rediss://`) when the connection traverses an
  untrusted network.
- The cache does not validate that returned values are still current on-chain. Combine
  with ledger sequence checks for security-sensitive reads.

### `rpcRateLimiter`

- `X-Forwarded-For` handling: the leftmost entry of the header is client-supplied and therefore spoofable — a caller can send a fresh fake address on every request to obtain a fresh rate-limit bucket. Prefer `trustedProxyHops` in `RpcRateLimiterOptions`: set it to the number of trusted reverse proxies in front of your service, and the limiter resolves the client address from the `X-Forwarded-For` entry that many positions from the right (the entry appended by your nearest proxy), which the client cannot forge. `trustProxy: true` without `trustedProxyHops` keeps the historical leftmost behaviour for deployments whose proxy overwrites the whole header; the limiter logs a one-time `console.warn` flagging the spoofability. If the header list is shorter than the hop count, or the header is absent, the limiter falls back to `req.ip` / `req.socket.remoteAddress` rather than trusting a client-supplied entry.
- The Lua token bucket script touches exactly one key per call (`KEYS[1]`), so
  each bucket lives on exactly one Redis node. In a Redis Cluster, a single-key
  script routes to the node that owns that slot — no hash-tags or cross-slot
  coordination are needed. Redis Cluster behaviour is untested; only
  single-instance Redis is covered by the CI integration tests (see
  [`docs/claims-audit.md`](docs/claims-audit.md) claim #46).
- By default the limiter fails open on Redis errors — requests pass through rather
  than being blocked. Set `failOpen: false` in `RpcRateLimiterOptions` to respond
  503 instead, which prevents unbounded traffic from reaching upstream when Redis
  is down. Only use `failOpen: false` if your service can tolerate 503 responses
  during Redis outages.
- Use `onError` in `RpcRateLimiterOptions` to receive Redis errors in your own
  logging or alerting pipeline instead of relying on the default `console.error`.
  Errors thrown by `onError` are swallowed so they cannot break the request path.
- Framework adapters (`honoRateLimiter`, `fastifyRateLimiter`) both call
  `limiter.check()` internally and share the same Redis buckets as the Express
  middleware. No separate configuration is needed for adapter-level rate limiting.

#### Unknown client identifier (unresolvable IP)

When a request arrives with no resolvable IP address (no `req.ip`, no
`req.socket?.remoteAddress`, and no `X-Forwarded-For` when `trustProxy` is
false), `resolveIdentifier` returns `null`. The `onUnknownIdentifier` option
in `RpcRateLimiterOptions` controls what happens next:

- **`"unknown-bucket"` (default)** — all such requests share one bucket,
  keyed `rl:<endpoint>:<tier>:unknown`. This means unrelated callers whose
  address cannot be resolved are limited together, and an attacker that can
  suppress its address can exhaust the shared pool to deny service to other
  unidentified callers. A warning is logged once per process via
  `console.warn` so the fallback is visible to operators.

- **`"reject"`** — the middleware responds 429 immediately without consuming
  any bucket tokens and without calling Redis. Use this in deployments where
  unresolvable addresses are unexpected (e.g. behind a proxy that always sets
  `X-Forwarded-For`) and shared lockout is not acceptable.

The default preserves historical behaviour. Deployments that require strict
per-caller isolation should use `"reject"` and ensure every request carries a
resolvable source address.

### `horizonEventHandler`

- **Secret validation:** `createHorizonEventHandler()` throws a `TypeError` when `secret` is empty or whitespace-only. Use a cryptographically random secret of at least 32 bytes (e.g. `openssl rand -hex 32`). Never fall back to a hardcoded or guessable default — set `HORIZON_WEBHOOK_SECRET` from a secrets manager or environment variable before starting the process.
- Uses `crypto.timingSafeEqual` for HMAC-SHA256 signature verification against the
  `x-stellar-signature` header (also accepts `x-signature-sha256`). The signature is
  accepted only when it is exactly 64 hexadecimal characters, case-insensitive, with an
  optional `sha256=` prefix; both sides are decoded from hex before the constant-time
  comparison. Never compare signatures with `===`. A header that passes a character-count
  check but is not hex (for example 64 multi-byte characters) is rejected with 401 — it
  cannot reach `timingSafeEqual` with mismatched byte lengths and crash the request.
- Request-body limit: `maxBodyBytes` defaults to 1 MiB and oversized requests receive HTTP 413 before signature verification or JSON parsing. Set a lower limit when your relay payloads are smaller. Configure the reverse proxy/load balancer in front of this handler to enforce its own request-body cap as well; do not rely on the application limit as the only ingress control. The Node HTTP receiver example also stops buffering once its 1 MiB cap is exceeded.
- Replay protection: payloads older than `maxAgeSeconds` (default 300 s) or more than
  60 s in the future are rejected with 400. Adjust `maxAgeSeconds` based on your clock
  skew tolerance.
- Horizon itself does not send webhooks. This handler is for use with a relay service
  that forwards Horizon event data as HMAC-signed HTTP POST requests. The relay must
  set the shared secret in the `x-stellar-signature` header.
- The in-memory idempotency store (`HorizonIdempotencyStore`) does not survive process
  restarts. Use `RedisIdempotencyStore` for durability across instances or restarts.
  By default, entries are purged lazily after `ttlSeconds` (default 300 s, matching the
  replay window), so the store no longer grows without bound under default use. Pass
  `maxEntries` in `HorizonIdempotencyStoreOptions` to also cap the entry count —
  the oldest entry is evicted first when the store is full.
- Event buffering is opt-in and bounded. The handler no longer creates an internal
  queue: without an injected `HorizonEventQueue`, accepted events go straight to
  `onEvent` and nothing accumulates in handler memory until restart. When you inject a
  queue, set `maxLength` so a stalled consumer cannot grow it without bound; with
  `overflow: "reject"` a full queue makes the handler answer 503 with
  `Retry-After: 1` without marking the event as seen (the relay can redeliver it),
  while `overflow: "drop-oldest"` silently discards the oldest buffered event — pick
  that mode only when losing the oldest event is acceptable. Draining an injected
  queue (`dequeue()`) is the application's responsibility; this library starts no
  background consumer.
- Delivery semantics are at most once. The event is marked as seen and answered
  with 202 Accepted before `onEvent` runs, and `onEvent` is never awaited, so a
  failure inside `onEvent` is invisible to the relay — it sees success and never
  redelivers. Failures are reported to `console.error` unless an `onError`
  callback is configured (errors thrown by `onError` itself are swallowed).
  Applications that must not lose an event should persist it inside `onEvent` or
  buffer accepted events in an injected queue with their own retry-on-drain logic.

### `wasmPipeline`

- Path traversal prevention is enforced via `validateWasmPath`. Always pass untrusted
  file paths through this function before reading or processing them.
- The pipeline computes SHA-256 matching the Stellar network's `wasm-hash`. Verify
  this hash on-chain before trusting a deployed contract. The hash match against the
  network was verified on 2026-11-27: WASM hash
  `cf46518c3c6cc678788e52340431638a21d56c1c42822dc2643f1af0e4f10391` matched the
  hash returned by the real upload (harness check A1 — see
  [`docs/testnet-run.md`](docs/testnet-run.md)).

### `transactionBatcher`

- Transaction signing should happen before passing tasks to the batcher. Do not pass
  unencrypted private keys through task closures.
- Transactions from one source account must carry consecutive sequence numbers. Concurrent submission from the same account will mostly fail with `txBadSeq`. Use `maxConcurrency: 1` to serialise tasks for a single account, or use separate funded channel accounts — one per concurrency slot — so each account's sequence advances independently. See [`docs/sequence-numbers.md`](docs/sequence-numbers.md) for a full explanation.
