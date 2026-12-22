/**
 * Horizon Event Callback Handler
 *
 * Verifies, deduplicates, and queues HMAC-signed HTTP callbacks that deliver
 * Stellar Horizon event data. Horizon itself exposes SSE streams and has no
 * built-in webhook mechanism; this handler is for use with a relay service
 * (one you operate or choose) that forwards Horizon events as signed HTTP POST
 * requests to your backend.
 *
 * What the handler checks on every inbound request:
 * - HMAC-SHA256 signature in the `x-stellar-signature` header — accepted only
 *   as exactly 64 hexadecimal characters (case-insensitive, optional
 *   `sha256=` prefix), compared as decoded bytes via `crypto.timingSafeEqual`
 *   (also accepts `x-signature-sha256`); anything else answers 401 rather
 *   than throwing, including multi-byte characters that pass a string-length
 *   check
 * - JSON body validity and required payload fields (`id`, `timestamp`, `type`, `data`)
 * - Payload age: rejects events older than `maxAgeSeconds` (default 300 s) and
 *   events more than 60 s in the future (clock-skew guard)
 * - Event ID idempotency: in-memory (`HorizonIdempotencyStore`) or Redis-backed
 *   (`RedisIdempotencyStore`) deduplication
 *
 * Features:
 * - Constant-time HMAC-SHA256 signature verification
 * - Configurable replay window (default 300 s)
 * - Injectable clock (`now` config option) — every replay-age computation and
 *   idempotency-store timestamp uses it, defaulting to `Date.now`
 * - In-memory idempotency store for single-instance deployments
 * - Redis-backed idempotency store using `SET NX EX` for multi-instance use
 * - Returns 202 Accepted immediately; fires `onEvent` callback asynchronously
 * - `onEvent` failures never change the 202 response: sync throws and rejected
 *   promises are reported to `config.onError` when provided (errors thrown by
 *   `onError` itself are swallowed) and otherwise to `console.error`. Because
 *   the event is marked seen before `onEvent` runs, delivery to `onEvent` is
 *   at most once — persist the event inside `onEvent` if you need stronger
 *   guarantees
 * - Opt-in event queue (`HorizonEventQueue`): no queue is created unless one is
 *   passed, so accepted events go straight to `onEvent` instead of piling up
 *   in handler memory until restart. An injected queue can be bounded with
 *   `maxLength` plus `overflow: "reject"` (handler answers 503 with
 *   `Retry-After: 1` and leaves the event unseen for redelivery) or
 *   `overflow: "drop-oldest"` (oldest buffered event is discarded)
 * - Typed Stellar event payload (`payment`, `account_credited`, `contract_event`, etc.)
 */

import { createHmac, timingSafeEqual } from "crypto";
import type { Redis } from "ioredis";

// ---------------------------------------------------------------------------
// Stellar Event Types
// ---------------------------------------------------------------------------

export type StellarEventType =
  | "payment"
  | "account_credited"
  | "account_debited"
  | "contract_event"
  | "ledger_closed"
  | "offer_created"
  | "offer_removed";

export interface HorizonEventPayload {
  /** Unique event identifier for idempotency (Horizon paging token or UUID) */
  id: string;
  /** Unix timestamp in seconds when the event was created */
  timestamp: number;
  /** Stellar event type */
  // eslint-disable-next-line @typescript-eslint/no-redundant-type-constituents -- StellarEventType documents the known values; string allows forward-compatible relay event types not yet in the union
  type: StellarEventType | string;
  /** Ledger sequence number this event occurred in */
  ledger?: number;
  /** Arbitrary event data (transaction hash, amounts, addresses, etc.) */
  data: Record<string, unknown>;
}

export interface HorizonEventHandlerConfig {
  /** HMAC-SHA256 secret shared with the relay service */
  secret: string;
  /** Maximum raw request body size in bytes (default: 1 MiB). Oversized bodies are rejected with HTTP 413 before HMAC verification or JSON parsing. */
  maxBodyBytes?: number;
  /** Maximum age of an event in seconds before it is rejected (default: 300) */
  maxAgeSeconds?: number;
  /**
   * Clock used for every age computation and for the idempotency-store
   * timestamps the handler passes down. Defaults to `Date.now`. Inject a
   * fixed clock (e.g. `() => 1_700_000_000_000`) to assert replay-window
   * boundary behaviour deterministically in tests without fake timers.
   */
  now?: () => number;
  /** Callback invoked with verified events for async processing */
  onEvent?: (payload: HorizonEventPayload) => void | Promise<void>;
  /**
   * Called when `onEvent` throws (synchronously) or returns a rejected
   * promise. Used instead of the `console.error` fallback when provided;
   * errors thrown by `onError` itself are swallowed so a failing observer
   * never breaks the handler. The event has already been acknowledged with
   * 202 at this point, so the relay will not redeliver it.
   */
  onError?: (err: unknown, payload: HorizonEventPayload) => void;
}

export interface HorizonEventRequest {
  /** Raw, unparsed body bytes — must not be pre-parsed */
  rawBody: Buffer;
  headers: Record<string, string | string[] | undefined>;
}

export interface HorizonEventResponse {
  status(code: number): HorizonEventResponse;
  json(body: unknown): void;
  end(body?: string): void;
  /**
   * Optional header setter. Used to send `Retry-After: 1` on 503 queue-full
   * responses; implementors without header support simply omit it.
   */
  setHeader?(name: string, value: string | number): void;
}

export interface HorizonEventResult {
  accepted: boolean;
  reason?: string;
  payload?: HorizonEventPayload;
}

// ---------------------------------------------------------------------------
// Idempotency Store interface
// ---------------------------------------------------------------------------

/**
 * Interface for event idempotency stores. Implement this to plug in your own
 * backend (e.g. PostgreSQL, DynamoDB).
 *
 * Optionally implement `hasAndMark` for an atomic check-and-set in a single
 * operation. When present, the handler uses it in preference to the separate
 * `has()` + `mark()` sequence, eliminating the TOCTOU race between the two
 * calls. `hasAndMark` returns `true` when the event was already seen (a
 * duplicate), or `false` when the event was freshly marked.
 */
export interface IdempotencyStore {
  has(eventId: string): boolean | Promise<boolean>;
  mark(eventId: string, ts: number): void | Promise<void>;
  /**
   * Optional atomic check-and-set. When provided, the handler calls this
   * instead of `has()` then `mark()`.
   * Returns `true` if the event was already seen (duplicate), `false` if it
   * was just marked for the first time.
   */
  hasAndMark?(eventId: string, ts: number): boolean | Promise<boolean>;
}

// ---------------------------------------------------------------------------
// In-memory Idempotency Store
// ---------------------------------------------------------------------------

/** Constructor options for `HorizonIdempotencyStore`. */
export interface HorizonIdempotencyStoreOptions {
  /**
   * TTL in seconds for each entry. When set, expired entries are purged lazily
   * on every `mark()` call (at most once per second). Defaults to `300` to
   * match the handler's default replay window, so the store no longer grows
   * without bound under default use.
   */
  ttlSeconds?: number;
  /**
   * Maximum number of entries the store will hold. When the store is full and a
   * new entry is marked, the oldest entry is evicted first. Omit for no size
   * cap beyond the TTL-based purge.
   */
  maxEntries?: number;
}

/**
 * In-memory idempotency store. Suitable for single-instance deployments or
 * testing. In production with multiple instances or process restarts, use
 * `RedisIdempotencyStore` instead.
 *
 * @param options - Optional bounds: `ttlSeconds` (default 300) and `maxEntries`.
 *   When `ttlSeconds` is set, expired entries are purged lazily on `mark()`
 *   (at most once per second). When `maxEntries` is set, the oldest entry is
 *   evicted when the store is full.
 */
export class HorizonIdempotencyStore implements IdempotencyStore {
  private seen: Map<string, number> = new Map();
  private readonly ttlSeconds: number;
  private readonly maxEntries: number | undefined;
  /** Wall-clock ms of the last lazy purge run; 0 means never. */
  private lastPurgeMs = 0;

  constructor(options: HorizonIdempotencyStoreOptions = {}) {
    this.ttlSeconds = options.ttlSeconds ?? 300;
    this.maxEntries = options.maxEntries;
  }

  has(eventId: string): boolean {
    return this.seen.has(eventId);
  }

  mark(eventId: string, ts: number): void {
    // Lazy TTL purge: at most once per second to bound overhead.
    const nowMs = Date.now();
    if (nowMs - this.lastPurgeMs >= 1000) {
      this.purgeExpired(this.ttlSeconds);
      this.lastPurgeMs = nowMs;
    }

    // maxEntries eviction: drop the oldest (first-inserted) entry.
    if (this.maxEntries !== undefined && this.seen.size >= this.maxEntries) {
      const oldest: string | undefined = this.seen.keys().next().value as string | undefined;
      if (oldest !== undefined) this.seen.delete(oldest);
    }

    this.seen.set(eventId, ts);
  }

  /** Purges events older than maxAgeSeconds. Call periodically in production. */
  purgeExpired(maxAgeSeconds: number): void {
    const cutoff = Math.floor(Date.now() / 1000) - maxAgeSeconds;
    for (const [id, ts] of this.seen) {
      if (ts < cutoff) this.seen.delete(id);
    }
  }

  get size(): number {
    return this.seen.size;
  }
}

// ---------------------------------------------------------------------------
// Redis-backed Idempotency Store
// ---------------------------------------------------------------------------

/**
 * Redis-backed idempotency store for production use.
 *
 * Uses `SET NX EX` (set-if-not-exists with TTL) for atomic idempotency checks.
 * Safe to use across multiple server instances and survives process restarts.
 * Keys use `${keyPrefix}${eventId}` and values are the event timestamp encoded
 * with `String(ts)`.
 *
 * @example
 * import Redis from "ioredis";
 * const redis = new Redis(process.env.REDIS_URL);
 * const idempotency = new RedisIdempotencyStore(redis, { ttlSeconds: 300 });
 * const handler = HorizonEventHandler.create({ secret: process.env.SECRET! }, idempotency);
 */
export class RedisIdempotencyStore implements IdempotencyStore {
  private readonly redis: Redis;
  private readonly ttlSeconds: number;
  private readonly keyPrefix: string;

  constructor(
    redis: Redis,
    options: {
      /** TTL for idempotency keys in seconds (default: 300, matching maxAgeSeconds) */
      ttlSeconds?: number;
      /** Redis key prefix (default: "horizon:idempotency:") */
      keyPrefix?: string;
    } = {}
  ) {
    this.redis = redis;
    this.ttlSeconds = options.ttlSeconds ?? 300;
    this.keyPrefix = options.keyPrefix ?? "horizon:idempotency:";
  }

  private key(eventId: string): string {
    return `${this.keyPrefix}${eventId}`;
  }

  /**
   * Atomically checks and marks an event as seen in a single Redis operation.
   * Returns true if the event was already seen, false if it was freshly marked.
   *
   * Uses SET NX EX to guarantee atomicity — no TOCTOU race between check and set.
   */
  async hasAndMark(eventId: string, ts: number): Promise<boolean> {
    const result = await this.redis.set(this.key(eventId), String(ts), "EX", this.ttlSeconds, "NX");
    // SET NX returns null when the key already existed → duplicate
    return result === null;
  }

  /**
   * Checks whether an event ID has been seen.
   * Note: prefer `hasAndMark()` for atomic check-and-set in a single round trip.
   */
  async has(eventId: string): Promise<boolean> {
    const result = await this.redis.exists(this.key(eventId));
    return result > 0;
  }

  /**
   * Marks an event ID as seen with the given timestamp. The Redis key is
   * `${keyPrefix}${eventId}` and its value is `String(ts)`.
   * Note: prefer `hasAndMark()` for atomic check-and-set in a single round trip.
   */
  async mark(eventId: string, ts: number): Promise<void> {
    await this.redis.set(this.key(eventId), String(ts), "EX", this.ttlSeconds, "NX");
  }
}

// ---------------------------------------------------------------------------
// Event Queue
// ---------------------------------------------------------------------------

/** Constructor options for `HorizonEventQueue`. */
export interface HorizonEventQueueOptions {
  /**
   * Maximum number of buffered events. Omit it for an unbounded queue
   * (the previous behaviour for injected queues).
   */
  maxLength?: number;
  /**
   * What happens when the queue is full (default: `"reject"`).
   * - `"reject"` — the handler answers 503 with `Retry-After: 1` and does not
   *   mark the event as seen, so the relay can redeliver it.
   * - `"drop-oldest"` — the oldest buffered event is dropped to make room.
   */
  overflow?: "reject" | "drop-oldest";
}

/**
 * Optional bounded buffer for accepted events.
 *
 * The handler never creates a queue on its own: pass an instance explicitly to
 * `createHorizonEventHandler()` / `HorizonEventHandler.create()` to buffer
 * events. Without one, verified events go straight to `onEvent` and nothing
 * accumulates in handler memory. With one, `maxLength` bounds the buffer and
 * `overflow` picks between rejecting new deliveries (503 + `Retry-After: 1`,
 * event left unseen for redelivery) and dropping the oldest buffered event.
 */
export class HorizonEventQueue {
  private queue: HorizonEventPayload[] = [];
  private readonly maxLength: number | undefined;
  private readonly overflow: "reject" | "drop-oldest";

  constructor(options: HorizonEventQueueOptions = {}) {
    const { maxLength, overflow = "reject" } = options;
    if (maxLength !== undefined && (!Number.isInteger(maxLength) || maxLength < 1)) {
      throw new TypeError(
        `HorizonEventQueueOptions.maxLength must be an integer >= 1, got ${String(maxLength)}`
      );
    }
    if (overflow !== "reject" && overflow !== "drop-oldest") {
      throw new TypeError(
        `HorizonEventQueueOptions.overflow must be "reject" or "drop-oldest", got ${String(overflow)}`
      );
    }
    this.maxLength = maxLength;
    this.overflow = overflow;
  }

  /**
   * Buffers one event. Returns `false` when the queue is full and the overflow
   * mode is `"reject"` (nothing is stored); returns `true` otherwise, including
   * after dropping the oldest event in `"drop-oldest"` mode.
   */
  enqueue(payload: HorizonEventPayload): boolean {
    if (this.maxLength !== undefined && this.queue.length >= this.maxLength) {
      if (this.overflow === "reject") return false;
      this.queue.shift();
    }
    this.queue.push(payload);
    return true;
  }

  dequeue(): HorizonEventPayload | undefined {
    return this.queue.shift();
  }

  get length(): number {
    return this.queue.length;
  }

  peek(): readonly HorizonEventPayload[] {
    return this.queue;
  }

  /**
   * Whether the next enqueue would be refused: the queue is bounded, full, and
   * configured to reject. Unbounded queues and `"drop-oldest"` queues never
   * refuse.
   */
  wouldReject(): boolean {
    return (
      this.maxLength !== undefined &&
      this.overflow === "reject" &&
      this.queue.length >= this.maxLength
    );
  }
}

// ---------------------------------------------------------------------------
// Signature helpers
// ---------------------------------------------------------------------------

/** Computes the expected HMAC-SHA256 signature for a raw body */
export function computeHorizonSignature(secret: string, rawBody: Buffer): string {
  return createHmac("sha256", secret).update(rawBody).digest("hex");
}

/**
 * Validates an inbound signature header against the expected HMAC.
 *
 * Accepts only a 64-character hexadecimal signature, case-insensitive, with an
 * optional `sha256=` prefix. Both sides are decoded from hex to raw bytes and
 * compared with `crypto.timingSafeEqual`, so an uppercase encoding of the
 * correct signature verifies and anything that is not exactly 64 hex characters
 * (including multi-byte characters that pass a naive string-length check)
 * returns `false` instead of throwing.
 */
export function verifyHorizonSignature(
  secret: string,
  rawBody: Buffer,
  signature: string
): boolean {
  if (!signature) return false;
  // Strip optional "sha256=" prefix
  const normalised = signature.replace(/^sha256=/, "");
  // Exactly 64 hexadecimal characters — nothing else can be a SHA-256 HMAC.
  if (!/^[0-9a-fA-F]{64}$/.test(normalised)) return false;
  const expected = computeHorizonSignature(secret, rawBody);
  // Decode both sides as hex so the byte lengths always match and uppercase
  // encodings of the same digest compare equal.
  return timingSafeEqual(Buffer.from(expected, "hex"), Buffer.from(normalised, "hex"));
}

// ---------------------------------------------------------------------------
// Payload validation
// ---------------------------------------------------------------------------

export function validateHorizonPayload(
  body: unknown
): { valid: true; payload: HorizonEventPayload } | { valid: false; reason: string } {
  if (typeof body !== "object" || body === null || Array.isArray(body))
    return { valid: false, reason: "Payload must be a JSON object" };

  const obj = body as Record<string, unknown>;

  if (typeof obj.id !== "string" || obj.id.trim() === "")
    return { valid: false, reason: "Missing or invalid field: id (string)" };

  if (typeof obj.timestamp !== "number" || !Number.isFinite(obj.timestamp))
    return { valid: false, reason: "Missing or invalid field: timestamp (number)" };

  if (typeof obj.type !== "string" || obj.type.trim() === "")
    return { valid: false, reason: "Missing or invalid field: type (string)" };

  if (typeof obj.data !== "object" || obj.data === null || Array.isArray(obj.data))
    return { valid: false, reason: "Missing or invalid field: data (object)" };

  return {
    valid: true,
    payload: {
      id: obj.id,
      timestamp: obj.timestamp,
      type: obj.type,
      ledger: typeof obj.ledger === "number" ? obj.ledger : undefined,
      data: obj.data as Record<string, unknown>,
    },
  };
}

// ---------------------------------------------------------------------------
// Main handler factory
// ---------------------------------------------------------------------------

/**
 * Creates a Horizon event handler that:
 * 1. Verifies HMAC-SHA256 signature (constant-time)
 * 2. Validates payload schema
 * 3. Rejects events older than maxAgeSeconds (replay attack prevention)
 * 4. Enforces idempotency via event ID tracking (in-memory or Redis)
 * 5. Enforces idempotency via event ID tracking (in-memory or Redis)
 * 6. Buffers the event in the injected queue (if any) and returns 202 Accepted
 *    immediately — or answers 503 with `Retry-After: 1` when a bounded queue
 *    configured with `overflow: "reject"` is full, without marking the event as
 *    seen so the relay can redeliver it
 *
 * @param config      - Handler configuration
 * @param idempotency - Idempotency store (injected for testability; use RedisIdempotencyStore in production)
 * @param queue       - Optional processing queue. None is created by default: without
 *                      this argument accepted events are handed to `onEvent` and nothing
 *                      is buffered in handler memory.
 */
export function createHorizonEventHandler(
  config: HorizonEventHandlerConfig,
  idempotency: IdempotencyStore = new HorizonIdempotencyStore(),
  queue?: HorizonEventQueue
): (req: HorizonEventRequest, res: HorizonEventResponse) => Promise<HorizonEventResult> {
  if (typeof config.secret !== "string" || config.secret.trim() === "") {
    throw new TypeError(
      "HorizonEventHandlerConfig.secret must be a non-empty, non-whitespace-only string. " +
        "Set HORIZON_WEBHOOK_SECRET to a random secret of at least 32 bytes."
    );
  }

  const maxBodyBytes = config.maxBodyBytes ?? 1_048_576;
  if (!Number.isSafeInteger(maxBodyBytes) || maxBodyBytes < 1) {
    throw new TypeError("HorizonEventHandlerConfig.maxBodyBytes must be a positive safe integer.");
  }

  const maxAge = config.maxAgeSeconds ?? 300;
  // Every age computation and idempotency-store timestamp flows through this
  // clock so boundary behaviour is testable without fake timers. The default
  // is byte-identical to the previous inline Date.now() reads.
  const now = config.now ?? Date.now;

  return async (req, res): Promise<HorizonEventResult> => {
    // Reject oversized bodies before HMAC verification or UTF-8/JSON parsing.
    if (req.rawBody.length > maxBodyBytes) {
      res
        .status(413)
        .json({
          error: "Payload Too Large",
          message: `Request body exceeds the ${maxBodyBytes}-byte limit`,
        });
      return { accepted: false, reason: "body_too_large" };
    }

    // 1. Signature verification
    const sigHeader = req.headers["x-stellar-signature"] ?? req.headers["x-signature-sha256"];
    const signature = Array.isArray(sigHeader) ? sigHeader[0] : (sigHeader ?? "");

    if (!verifyHorizonSignature(config.secret, req.rawBody, signature)) {
      res.status(401).json({ error: "Unauthorized", message: "Invalid or missing signature" });
      return { accepted: false, reason: "invalid_signature" };
    }

    // 2. Parse body
    let parsed: unknown;
    try {
      parsed = JSON.parse(req.rawBody.toString("utf8"));
    } catch {
      res.status(400).json({ error: "Bad Request", message: "Invalid JSON body" });
      return { accepted: false, reason: "invalid_json" };
    }

    // 3. Validate schema
    const validation = validateHorizonPayload(parsed);
    if (!validation.valid) {
      res.status(400).json({ error: "Bad Request", message: validation.reason });
      return { accepted: false, reason: "invalid_payload" };
    }

    const { payload } = validation;

    // 4. Replay attack check — age is a pure function of the injected clock
    const nowSec = Math.floor(now() / 1000);
    const age = nowSec - payload.timestamp;

    if (age > maxAge) {
      res.status(400).json({ error: "Bad Request", message: `Event too old (age: ${age}s)` });
      return { accepted: false, reason: "replay_attack" };
    }
    if (age < -60) {
      res
        .status(400)
        .json({ error: "Bad Request", message: "Event timestamp too far in the future" });
      return { accepted: false, reason: "future_timestamp" };
    }

    // 5. Queue capacity — checked before the idempotency mark so a refused
    //    event stays unseen and the relay can redeliver it once space frees up.
    if (queue?.wouldReject()) {
      res.setHeader?.("Retry-After", "1");
      res.status(503).json({ error: "Service Unavailable", message: "Event queue is full" });
      return { accepted: false, reason: "queue_full" };
    }

    // 6. Idempotency check
    // Prefer hasAndMark() when the store provides it (atomic check-and-set,
    // no TOCTOU race). Fall back to the separate has() + mark() sequence.
    if (typeof idempotency.hasAndMark === "function") {
      const isDuplicate = await idempotency.hasAndMark(payload.id, nowSec);
      if (isDuplicate) {
        res.status(202).json({ status: "accepted", duplicate: true, id: payload.id });
        return { accepted: true, reason: "duplicate", payload };
      }
    } else {
      if (await idempotency.has(payload.id)) {
        res.status(202).json({ status: "accepted", duplicate: true, id: payload.id });
        return { accepted: true, reason: "duplicate", payload };
      }
      await idempotency.mark(payload.id, nowSec);
    }

    // 7. Enqueue (only when a queue was injected) and respond 202
    if (queue) queue.enqueue(payload);

    if (config.onEvent) {
      // Report failures without letting them change the already-sent 202.
      // A synchronous throw from onEvent must be caught here too, otherwise
      // it would escape the handler and fail the request after the event was
      // marked as seen.
      const report = (err: unknown): void => {
        if (config.onError) {
          try {
            config.onError(err, payload);
          } catch {
            // Swallowed: a failing observer must not break the handler.
          }
          return;
        }
        console.error("[HorizonEventHandler] onEvent error:", err);
      };
      try {
        Promise.resolve(config.onEvent(payload)).catch(report);
      } catch (err) {
        report(err);
      }
    }

    res.status(202).json({ status: "accepted", id: payload.id, type: payload.type });
    return { accepted: true, payload };
  };
}

/**
 * Convenience class for OO usage.
 *
 * @example
 * // Single-instance / testing — in-memory idempotency:
 * const handler = HorizonEventHandler.create({ secret: process.env.SECRET! });
 * app.post('/horizon/events', handler.middleware());
 *
 * // Production — Redis-backed idempotency:
 * const idempotency = new RedisIdempotencyStore(redis, { ttlSeconds: 300 });
 * const handler = HorizonEventHandler.create({ secret: process.env.SECRET! }, idempotency);
 * app.post('/horizon/events', handler.middleware());
 */
export class HorizonEventHandler {
  private readonly handler: ReturnType<typeof createHorizonEventHandler>;

  private constructor(handler: ReturnType<typeof createHorizonEventHandler>) {
    this.handler = handler;
  }

  static create(
    config: HorizonEventHandlerConfig,
    idempotency?: IdempotencyStore,
    queue?: HorizonEventQueue
  ): HorizonEventHandler {
    return new HorizonEventHandler(createHorizonEventHandler(config, idempotency, queue));
  }

  middleware(): (
    req: HorizonEventRequest,
    res: HorizonEventResponse
  ) => Promise<HorizonEventResult> {
    return this.handler;
  }
}
