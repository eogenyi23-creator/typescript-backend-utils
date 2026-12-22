/**
 * Stellar RPC / Horizon Rate Limiter
 *
 * Implements a Token Bucket algorithm using Redis with atomic Lua scripts.
 * Designed specifically for protecting Stellar RPC node and Horizon API
 * endpoints from being overloaded — both by your own services and by
 * external callers to your dApp backend.
 *
 * Stellar context:
 * - Soroban RPC nodes (soroban-rpc) enforce per-IP and global rate limits.
 * - Horizon has published rate limits (default: 3600 req/hr per IP).
 * - This limiter lets you apply your own limits before requests hit upstream,
 *   preventing 429s from cascading into your application.
 *
 * Features:
 * - Token bucket with lazy replenishment (atomic Lua script in Redis)
 * - Two built-in tiers: 'public' (60 req/min) and 'authenticated' (300 req/min)
 * - Custom tier support: pass any non-empty, header/key-safe tier name and a full
 *   RpcRateLimiterConfig; the tier gets its own isolated Redis bucket
 * - Fails open on Redis outages to prevent crashes (configurable via failOpen)
 * - onError hook for observability on Redis failures
 * - check(identifier) for non-Express callers (job queues, gRPC, WebSocket)
 * - Framework-agnostic middleware interface (Express)
 * - Adapters: Hono (src/adapters/hono.ts), Fastify (src/adapters/fastify.ts)
 * - `trustProxy` option to honour X-Forwarded-For from a trusted upstream, plus a
 *   `trustedProxyHops` option that counts X-Forwarded-For entries from the right
 *   (proxy-appended) so clients cannot spoof a fresh bucket per request
 * - Bucket key TTL sized to the full refill time (ceil(maxTokens / refillRate),
 *   never below windowSeconds) so a drained bucket is never reset to full early
 *   by key expiry
 * - 429 responses carry the standard `Retry-After` header (plus the historical
 *   `X-RateLimit-Retry-After`) with the same whole-seconds value
 */

import type { Redis } from "ioredis";

export interface RpcRateLimiterConfig {
  /** Maximum tokens (requests) allowed per window */
  maxTokens: number;
  /**
   * Window duration in seconds. Only informational for the token-bucket maths:
   * it is reported in the `X-RateLimit-Window` header and acts as the lower
   * bound for the Redis key TTL.
   */
  windowSeconds: number;
  /**
   * Token refill rate: tokens added per second. Together with `maxTokens` it
   * determines how long an empty bucket takes to refill completely
   * (`maxTokens / refillRate` seconds) and therefore how long the Redis key
   * must survive: see `computeBucketTtlSeconds`.
   */
  refillRate: number;
}

export interface RateLimitResult {
  allowed: boolean;
  remaining: number;
  retryAfter: number; // seconds until next token is available
}

/**
 * Built-in tier configurations suited to common Stellar backend usage patterns.
 *
 * 'public'        — unauthenticated callers (e.g. wallet connection)
 * 'authenticated' — signed-in users (e.g. transaction submission)
 *
 * Custom tier names (any non-empty, header/key-safe string) are also accepted by
 * `createRpcRateLimiter` and `RpcRateLimiter.create`. A custom tier must supply a
 * full `RpcRateLimiterConfig` via the `config` parameter.
 */
const TIER_CONFIGS: Record<"public" | "authenticated", RpcRateLimiterConfig> = {
  public: {
    maxTokens: 60,
    windowSeconds: 60,
    refillRate: 1.0, // 1 token/sec
  },
  authenticated: {
    maxTokens: 300,
    windowSeconds: 60,
    refillRate: 5.0, // 5 tokens/sec
  },
};

/**
 * Characters that are safe in HTTP header values and Redis key segments.
 * Rejects control characters (0x00–0x1F, 0x7F) and characters with special
 * meaning in HTTP headers or Redis key patterns (`\r`, `\n`, space, `:`, `*`).
 */
const SAFE_TIER_RE = /^[a-zA-Z0-9_\-./]+$/;

/**
 * Validates a tier name. Built-in tiers are always valid.
 * Custom tiers must be non-empty strings whose characters are safe for use in
 * HTTP header values and Redis key segments (letters, digits, `_`, `-`, `.`, `/`).
 *
 * Throws `TypeError` on invalid input.
 */
export function validateTierName(tier: string): void {
  if (typeof tier !== "string" || tier.length === 0) {
    throw new TypeError(
      `RpcRateLimiter: tier must be a non-empty string, got ${JSON.stringify(tier)}`
    );
  }
  if (!SAFE_TIER_RE.test(tier)) {
    throw new TypeError(
      `RpcRateLimiter: tier name "${tier}" contains characters that are not safe for use ` +
        `in HTTP headers or Redis keys. Use only letters, digits, "_", "-", ".", or "/".`
    );
  }
}

/**
 * Lua script for atomic token bucket check-and-consume.
 *
 * KEYS[1] = bucket key (e.g. "rl:soroban-rpc:public:{ip}")
 * ARGV[1] = maxTokens
 * ARGV[2] = refillRate  (tokens per second, float)
 * ARGV[3] = now         (current unix timestamp in ms)
 * ARGV[4] = ttlSeconds   (Redis key TTL in seconds: max(windowSeconds,
 *                        ceil(maxTokens / refillRate)) — see
 *                        computeBucketTtlSeconds)
 *
 * Returns: [allowed (0|1), remaining_tokens, retry_after_seconds]
 */
const TOKEN_BUCKET_LUA = `
local key         = KEYS[1]
local max_tokens  = tonumber(ARGV[1])
local refill_rate = tonumber(ARGV[2])
local now_ms      = tonumber(ARGV[3])
local ttl_sec     = tonumber(ARGV[4])

local data = redis.call('HMGET', key, 'tokens', 'last_refill')
local tokens      = tonumber(data[1])
local last_refill = tonumber(data[2])

if tokens == nil then
  tokens      = max_tokens
  last_refill = now_ms
end

local elapsed_sec = (now_ms - last_refill) / 1000
local new_tokens  = elapsed_sec * refill_rate
tokens = math.min(max_tokens, tokens + new_tokens)

local allowed     = 0
local retry_after = 0

if tokens >= 1 then
  tokens  = tokens - 1
  allowed = 1
else
  local tokens_needed = 1 - tokens
  retry_after = math.ceil(tokens_needed / refill_rate)
end

redis.call('HMSET', key, 'tokens', tokens, 'last_refill', now_ms)
redis.call('EXPIRE', key, ttl_sec)

return {allowed, math.floor(tokens), retry_after}
`;

/** Framework-agnostic request interface */
export interface RpcRequest {
  headers: Record<string, string | string[] | undefined>;
  ip?: string;
  socket?: { remoteAddress?: string };
}

export interface RpcResponse {
  status(code: number): RpcResponse;
  setHeader(name: string, value: string | number): void;
  end(body?: string): void;
}

export type NextFunction = () => void | Promise<void>;

/**
 * Options for createRpcRateLimiter / RpcRateLimiter.create
 */
export interface RpcRateLimiterOptions {
  /**
   * When true, the rate limiter will trust the `X-Forwarded-For` header to
   * determine the real client IP. Only enable this if your service sits behind
   * a trusted reverse proxy (nginx, AWS ALB, Cloudflare, etc.) that sets this
   * header — otherwise clients can spoof it to bypass per-IP limits.
   *
   * Note: with only `trustProxy: true`, the **leftmost** (client-supplied)
   * `X-Forwarded-For` entry is used, and that entry is spoofable — a client
   * can send a fresh fake address on every request to get a fresh bucket. A
   * one-time `console.warn` reminds you of this. Prefer `trustedProxyHops`,
   * which counts entries from the right (the proxy-appended end) and cannot be
   * influenced by the client.
   *
   * Default: false (uses req.ip / req.socket.remoteAddress only)
   */
  trustProxy?: boolean;

  /**
   * Number of trusted reverse proxies in front of the service. When set, the
   * client address is taken from the `X-Forwarded-For` entry that many
   * positions from the **right** of the list — `trustedProxyHops: 1` selects
   * the entry appended by the nearest proxy, which the client cannot forge
   * (a proxy appends the address it actually saw to the right of whatever the
   * client sent). Values must be integers ≥ 1; anything else throws a
   * `TypeError` at creation time.
   *
   * If the `X-Forwarded-For` list is shorter than the number of hops (or the
   * header is absent), the middleware falls back to `req.ip` /
   * `req.socket.remoteAddress`.
   *
   * When `trustedProxyHops` is set, it takes precedence over the leftmost
   * behaviour of `trustProxy: true`.
   *
   * Default: undefined (leftmost X-Forwarded-For entry when `trustProxy` is
   * true; direct socket address otherwise)
   */
  trustedProxyHops?: number;

  /**
   * Called instead of `console.error` when a Redis error occurs.
   * Receives the error and a context object with `endpoint` and `identifier`.
   * Any error thrown by `onError` is swallowed so it cannot break the request path.
   *
   * Default: undefined (falls back to console.error)
   */
  onError?: (err: unknown, ctx: { endpoint: string; identifier: string }) => void;

  /**
   * When false, a Redis error causes the middleware to respond 503 with a JSON
   * body and `Retry-After: 1` instead of calling `next()`.
   *
   * Default: true (fail open — allow requests through when Redis is unreachable)
   */
  failOpen?: boolean;

  /**
   * Controls behaviour when no client IP can be resolved (req.ip and
   * req.socket?.remoteAddress are both undefined/null, and trustProxy is false
   * or X-Forwarded-For is absent).
   *
   * - `"unknown-bucket"` (default) — all unresolvable addresses are grouped
   *   into a single shared bucket keyed `rl:<endpoint>:<tier>:unknown`. This
   *   preserves the historical behaviour but means unrelated unidentified
   *   callers share one rate-limit token pool. A warning is logged once per
   *   process to make the fallback visible to operators.
   *
   * - `"reject"` — the middleware responds 429 immediately with a clear
   *   message and does **not** consume any bucket tokens. No Redis call is
   *   made. Use this when unresolvable addresses are unexpected in production
   *   and you do not want one class of callers silently sharing a bucket.
   *
   * Default: `"unknown-bucket"`
   */
  onUnknownIdentifier?: "unknown-bucket" | "reject";
}

/**
 * Tracks whether the unknown-identifier fallback warning has already been
 * logged to avoid flooding logs. Reset between tests if needed.
 */
let _unknownIdentifierWarned = false;

/**
 * Tracks whether the trustProxy/leftmost spoofability warning has already been
 * logged to avoid flooding logs. Reset between tests if needed.
 */
let _trustProxyLeftmostWarned = false;

/**
 * Resets the once-per-process trustProxy leftmost-spoofability warning flag.
 * Exported for use in tests only; do not call in production code.
 */
export function _resetTrustProxyWarning(): void {
  _trustProxyLeftmostWarned = false;
}

/**
 * Splits an `X-Forwarded-For` header value (single comma-separated string,
 * array of strings, or undefined) into a trimmed list of addresses.
 */
function parseForwardedFor(forwarded: string | string[] | undefined): string[] {
  const raw = Array.isArray(forwarded) ? forwarded.join(",") : forwarded;
  if (typeof raw !== "string" || raw.length === 0) return [];
  return raw
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
}

/**
 * Resets the once-per-process unknown-identifier warning flag.
 * Exported for use in tests only; do not call in production code.
 */
export function _resetUnknownIdentifierWarning(): void {
  _unknownIdentifierWarned = false;
}

/**
 * Resolves the real client identifier from the request.
 *
 * Resolution order:
 *
 * 1. `trustedProxyHops` (when set) — the `X-Forwarded-For` entry that many
 *    positions from the right of the list. `trustedProxyHops: 1` selects the
 *    entry appended by the nearest trusted proxy; the client cannot forge it
 *    because proxies append to the right of whatever the client sent. If the
 *    list is shorter than the hop count (or the header is absent), resolution
 *    falls through to the direct socket address.
 * 2. `trustProxy: true` (without `trustedProxyHops`) — the leftmost
 *    (client-supplied) `X-Forwarded-For` entry. This is spoofable: a client
 *    can send a fresh fake address on every request. A one-time `console.warn`
 *    flags this to operators.
 * 3. Otherwise — `req.ip` / `req.socket.remoteAddress`.
 *
 * Returns `null` when no identifier can be resolved (no IP, no socket address,
 * and X-Forwarded-For is absent or unusable).
 */
function resolveIdentifier(
  req: RpcRequest,
  trustProxy: boolean,
  trustedProxyHops?: number
): string | null {
  if (trustedProxyHops !== undefined) {
    const list = parseForwardedFor(req.headers["x-forwarded-for"]);
    const index = list.length - trustedProxyHops;
    if (index >= 0 && index < list.length) return list[index];
    // List shorter than the hop count (or header absent): fall through to the
    // direct socket address rather than trusting a client-supplied entry.
  } else if (trustProxy) {
    if (!_trustProxyLeftmostWarned) {
      _trustProxyLeftmostWarned = true;
      console.warn(
        "[RpcRateLimiter] trustProxy: true resolves the client IP from the leftmost " +
          "(client-supplied) X-Forwarded-For entry, which is spoofable — a caller can send " +
          "a fresh fake address per request to get a fresh rate-limit bucket. " +
          "Set trustedProxyHops to the number of trusted reverse proxies in front of this " +
          "service to select the proxy-appended entry instead."
      );
    }
    const list = parseForwardedFor(req.headers["x-forwarded-for"]);
    if (list.length > 0) return list[0];
  }
  const direct = req.ip ?? req.socket?.remoteAddress;
  if (direct !== undefined && direct !== null) return direct;
  return null;
}

/**
 * Computes the Redis key TTL for a bucket, in whole seconds.
 *
 * The TTL must cover the time an empty bucket needs to refill completely —
 * `maxTokens / refillRate` seconds, rounded up — so that a client who drains
 * the bucket never gets a fresh full bucket merely by waiting for key expiry.
 * It is never shorter than `windowSeconds`, so the value reported in the
 * `X-RateLimit-Window` header stays a valid lower bound for the key lifetime.
 *
 * `windowSeconds` and `refillRate` are configured independently: with
 * `maxTokens: 100`, `refillRate: 0.01` (full refill takes 10,000 s) and
 * `windowSeconds: 60`, the TTL is 10,000 s, not 60 s.
 */
export function computeBucketTtlSeconds(config: RpcRateLimiterConfig): number {
  const timeToFullSeconds = Math.ceil(config.maxTokens / config.refillRate);
  return Math.max(config.windowSeconds, timeToFullSeconds);
}

/**
 * Executes the token-bucket Lua script against Redis and returns a RateLimitResult.
 * This is the shared internal core used by both middleware() and check().
 *
 * Bucket key format: rl:<endpoint>:<tier>:<identifier>
 */
async function runTokenBucket(
  redis: Redis,
  bucketKey: string,
  config: RpcRateLimiterConfig
): Promise<RateLimitResult> {
  const nowMs = Date.now();
  const ttlSeconds = computeBucketTtlSeconds(config);
  const result = (await redis.eval(
    TOKEN_BUCKET_LUA,
    1,
    bucketKey,
    String(config.maxTokens),
    String(config.refillRate),
    String(nowMs),
    String(ttlSeconds)
  )) as [number, number, number];

  const [allowed, remaining, retryAfter] = result;
  return {
    allowed: allowed === 1,
    remaining,
    retryAfter,
  };
}

/**
 * Validates the fully merged limiter configuration at creation time.
 *
 * Every field must be present and usable before any request is served: an
 * invalid value would otherwise surface inside the Lua script at request time
 * (`tonumber("undefined")` → nil arithmetic, or `refillRate: 0` dividing by
 * zero and yielding an `inf` retry-after). Throws a `TypeError` naming the
 * offending field and the bad value.
 */
function validateResolvedConfig(endpoint: string, config: RpcRateLimiterConfig): void {
  if (typeof endpoint !== "string" || endpoint.length === 0) {
    throw new TypeError(
      `RpcRateLimiter: endpoint must be a non-empty string, got ${JSON.stringify(endpoint)}`
    );
  }
  for (const field of ["maxTokens", "refillRate", "windowSeconds"] as const) {
    const value = config[field];
    if (typeof value !== "number" || !Number.isFinite(value)) {
      throw new TypeError(
        `RpcRateLimiter: ${field} must be a finite number, got ${JSON.stringify(value)}`
      );
    }
  }
  if (config.maxTokens < 1) {
    throw new TypeError(
      `RpcRateLimiter: maxTokens must be >= 1 (a zero-capacity bucket blocks every request), got ${JSON.stringify(config.maxTokens)}`
    );
  }
  if (config.refillRate <= 0) {
    throw new TypeError(
      `RpcRateLimiter: refillRate must be > 0 (a zero refill rate divides by zero in the Lua script and returns an infinite retry-after), got ${JSON.stringify(config.refillRate)}`
    );
  }
  if (config.windowSeconds <= 0) {
    throw new TypeError(
      `RpcRateLimiter: windowSeconds must be > 0, got ${JSON.stringify(config.windowSeconds)}`
    );
  }
}

/**
 * Creates an RPC rate limiter for the given tier and endpoint name.
 *
 * @param endpoint  - Logical name for the endpoint (e.g. 'soroban-rpc', 'horizon')
 * @param tier      - 'public', 'authenticated', or a custom tier name. Custom tiers
 *                    require a full `config` override with `maxTokens`, `refillRate`,
 *                    and `windowSeconds`.
 * @param redis     - ioredis client instance
 * @param config    - Optional custom rate limit config (overrides tier defaults).
 *                    Required when `tier` is not 'public' or 'authenticated'.
 * @param options   - Additional options (e.g. trustProxy, onError, failOpen)
 */
export function createRpcRateLimiter(
  endpoint: string,
  tier: string,
  redis: Redis,
  config?: Partial<RpcRateLimiterConfig>,
  options: RpcRateLimiterOptions = {}
): (req: RpcRequest, res: RpcResponse, next: NextFunction) => Promise<void> {
  validateTierName(tier);

  const builtIn = (TIER_CONFIGS as Record<string, RpcRateLimiterConfig | undefined>)[tier];
  if (
    !builtIn &&
    (!config ||
      config.maxTokens === undefined ||
      config.refillRate === undefined ||
      config.windowSeconds === undefined)
  ) {
    throw new TypeError(
      `RpcRateLimiter: tier "${tier}" is not a built-in tier ('public' or 'authenticated'). ` +
        `Supply a full config override with maxTokens, refillRate, and windowSeconds. ` +
        `If you meant a built-in tier, check the tier name for typos.`
    );
  }

  const baseConfig: RpcRateLimiterConfig = builtIn ?? (config as RpcRateLimiterConfig);
  const resolvedConfig: RpcRateLimiterConfig = { ...baseConfig, ...config };
  // Fail loudly at creation time rather than inside the Lua script at request
  // time (undefined/NaN fields, zero refill rates, empty endpoints).
  validateResolvedConfig(endpoint, resolvedConfig);
  const trustProxy = options.trustProxy ?? false;
  const trustedProxyHops = options.trustedProxyHops;
  if (
    trustedProxyHops !== undefined &&
    (typeof trustedProxyHops !== "number" ||
      !Number.isInteger(trustedProxyHops) ||
      trustedProxyHops < 1)
  ) {
    throw new TypeError(
      `RpcRateLimiter: trustedProxyHops must be an integer >= 1, got ${JSON.stringify(trustedProxyHops)}`
    );
  }
  const failOpen = options.failOpen ?? true;
  const onUnknownIdentifier = options.onUnknownIdentifier ?? "unknown-bucket";

  return async (req: RpcRequest, res: RpcResponse, next: NextFunction): Promise<void> => {
    const resolved = resolveIdentifier(req, trustProxy, trustedProxyHops);

    // Handle unresolvable identifiers
    let identifier: string;
    if (resolved === null) {
      if (onUnknownIdentifier === "reject") {
        res.status(429).end(
          JSON.stringify({
            error: "Too Many Requests",
            retryAfter: 0,
            message: `Rate limit: client address could not be determined for ${endpoint}. Configure a trusted proxy or ensure the request carries a source address.`,
          })
        );
        return;
      }
      // "unknown-bucket" — warn once per process, then fall through
      if (!_unknownIdentifierWarned) {
        _unknownIdentifierWarned = true;
        console.warn(
          `[RpcRateLimiter:${endpoint}] Client IP could not be resolved; all such requests share the "unknown" bucket. ` +
            `Set onUnknownIdentifier: "reject" to respond 429 instead, or ensure a trusted proxy sets the source address.`
        );
      }
      identifier = "unknown";
    } else {
      identifier = resolved;
    }

    const bucketKey = `rl:${endpoint}:${tier}:${identifier}`;

    try {
      const { allowed, remaining, retryAfter } = await runTokenBucket(
        redis,
        bucketKey,
        resolvedConfig
      );

      res.setHeader("X-RateLimit-Limit", resolvedConfig.maxTokens);
      res.setHeader("X-RateLimit-Remaining", remaining);
      res.setHeader("X-RateLimit-Window", resolvedConfig.windowSeconds);

      if (!allowed) {
        // Standard header for HTTP clients, proxies, and SDKs, plus the
        // X-RateLimit-* variant kept for backward compatibility — same value.
        res.setHeader("Retry-After", retryAfter);
        res.setHeader("X-RateLimit-Retry-After", retryAfter);
        res.status(429).end(
          JSON.stringify({
            error: "Too Many Requests",
            retryAfter,
            message: `Rate limit exceeded for ${endpoint}. Retry in ${retryAfter}s.`,
          })
        );
        return;
      }

      await next();
    } catch (err) {
      // Notify the caller about the error
      if (options.onError) {
        try {
          options.onError(err, { endpoint, identifier });
        } catch {
          // swallow errors thrown by onError
        }
      } else {
        console.error(`[RpcRateLimiter:${endpoint}] Redis error, failing open:`, err);
      }

      if (!failOpen) {
        res.setHeader("Retry-After", 1);
        res.status(503).end(
          JSON.stringify({
            error: "Service Unavailable",
            retryAfter: 1,
            message: `Rate limiter unavailable for ${endpoint}. Retry in 1s.`,
          })
        );
        return;
      }

      // Fail-open: allow the request through if Redis is unreachable
      await next();
    }
  };
}

/**
 * Convenience class wrapping createRpcRateLimiter for OO usage.
 *
 * @example
 * // Behind a trusted reverse proxy (e.g. nginx / AWS ALB):
 * const limiter = RpcRateLimiter.create('soroban-rpc', redis, 'public', {}, { trustProxy: true });
 * app.use('/rpc', limiter.middleware());
 *
 * // Direct exposure (no proxy):
 * const limiter = RpcRateLimiter.create('soroban-rpc', redis);
 * app.use('/rpc', limiter.middleware());
 *
 * // Non-Express usage (job queues, gRPC, WebSocket):
 * const result = await limiter.check('user-123');
 * if (!result.allowed) { ... }
 */
export class RpcRateLimiter {
  private readonly endpoint: string;
  private readonly tier: string;
  private readonly redis: Redis;
  private readonly resolvedConfig: RpcRateLimiterConfig;
  private readonly handler: ReturnType<typeof createRpcRateLimiter>;
  private readonly options: RpcRateLimiterOptions;

  private constructor(
    endpoint: string,
    tier: string,
    redis: Redis,
    resolvedConfig: RpcRateLimiterConfig,
    options: RpcRateLimiterOptions,
    handler: ReturnType<typeof createRpcRateLimiter>
  ) {
    this.endpoint = endpoint;
    this.tier = tier;
    this.redis = redis;
    this.resolvedConfig = resolvedConfig;
    this.options = options;
    this.handler = handler;
  }

  static create(
    endpoint: string,
    redis: Redis,
    tier: string = "public",
    config?: Partial<RpcRateLimiterConfig>,
    options?: RpcRateLimiterOptions
  ): RpcRateLimiter {
    const opts = options ?? {};
    const handler = createRpcRateLimiter(endpoint, tier, redis, config, opts);
    // resolvedConfig for check() — mirrors the logic in createRpcRateLimiter
    const builtIn = (TIER_CONFIGS as Record<string, RpcRateLimiterConfig | undefined>)[tier];
    const baseConfig: RpcRateLimiterConfig = builtIn ?? (config as RpcRateLimiterConfig);
    const resolvedConfig: RpcRateLimiterConfig = { ...baseConfig, ...config };
    return new RpcRateLimiter(endpoint, tier, redis, resolvedConfig, opts, handler);
  }

  /**
   * Check the rate limit for a given identifier without an HTTP request/response.
   *
   * Uses the same bucket key format as middleware: `rl:<endpoint>:<tier>:<identifier>`,
   * so both share state.
   *
   * On a Redis error, resolves with a fail-open result:
   *   `{ allowed: true, remaining: maxTokens, retryAfter: 0 }`
   *
   * @param identifier - Arbitrary string identifying the caller (IP, user ID, etc.)
   */
  async check(identifier: string): Promise<RateLimitResult> {
    const bucketKey = `rl:${this.endpoint}:${this.tier}:${identifier}`;

    try {
      return await runTokenBucket(this.redis, bucketKey, this.resolvedConfig);
    } catch (err) {
      if (this.options.onError) {
        try {
          this.options.onError(err, { endpoint: this.endpoint, identifier });
        } catch {
          // swallow errors thrown by onError
        }
      }
      // Fail-open: return a permissive result when Redis is unreachable
      return {
        allowed: true,
        remaining: this.resolvedConfig.maxTokens,
        retryAfter: 0,
      };
    }
  }

  middleware(): (req: RpcRequest, res: RpcResponse, next: NextFunction) => Promise<void> {
    return this.handler;
  }
}
