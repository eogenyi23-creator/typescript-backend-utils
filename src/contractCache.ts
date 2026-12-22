/**
 * Soroban Contract State Cache — Ledger-Sequence-Aware
 *
 * Two-tier caching strategy for Soroban contract data reads, with expiration
 * driven by the real on-chain TTL model rather than wall-clock guesses.
 *
 * ## How Soroban TTL works
 *
 * Every CONTRACT_DATA and CONTRACT_CODE ledger entry has a companion TTL entry
 * that records `liveUntilLedgerSeq` — the last ledger at which the entry is
 * still considered live. The Soroban RPC returns this field on every
 * `getLedgerEntries` response entry.
 *
 * - If `currentLedger > liveUntilLedgerSeq` the entry has expired/been archived.
 *   Restoring it requires a `RestoreFootprintOperation`, not a normal refetch.
 * - If `liveUntilLedgerSeq === 0` the RPC signals the entry is no longer live.
 *
 * Durability also matters:
 * - **Persistent** entries survive indefinitely as long as their TTL is extended
 *   (e.g. via `ExtendFootprintTTLOp`). They must be explicitly restored after
 *   archival — they are never silently deleted, just moved to the archive.
 * - **Temporary** entries are deleted permanently when their TTL expires; there
 *   is no restore path. They should be cached more conservatively.
 *
 * ## What this cache does
 *
 * 1. Stores each entry alongside its `liveUntilLedgerSeq` and `durability`.
 * 2. Tracks the current network ledger sequence via a short-lived
 *    `LedgerSequenceTracker` that re-fetches `getLatestLedger` at most once
 *    every `ledgerPollIntervalMs` (default 4 s — slightly less than one ledger).
 * 3. On every cache read, compares the stored `liveUntilLedgerSeq` against the
 *    current ledger. If expired:
 *    - Persistent entry → returns `{ entryArchived: true }` so the caller knows
 *      a `RestoreFootprintOp` is needed before refetching.
 *    - Temporary entry → returns a plain cache miss (the entry is gone on-chain).
 * 4. Wall-clock TTL (via LRU) acts as a secondary safety net to evict entries
 *    whose `liveUntilLedgerSeq` the cache has not yet noticed (e.g. during a
 *    ledger-sequence poll interval).
 *
 * ## What the caller must provide
 *
 * The caller's `fetch` function must return a `SorobanEntryResult<T>` that
 * includes `liveUntilLedgerSeq` and `durability` as returned by the RPC.
 * These come directly from the `getLedgerEntries` or `getContractData` response.
 */

import type { Redis } from "ioredis";

// ---------------------------------------------------------------------------
// Public types
// ---------------------------------------------------------------------------

/** Soroban storage durability, mirroring xdr.ContractDataDurability */
export type ContractDataDurability = "persistent" | "temporary";

/**
 * The result shape the caller's fetch function must return.
 * Maps directly onto the fields returned by `getLedgerEntries`.
 */
export interface SorobanEntryResult<T> {
  /** The decoded contract data value */
  value: T;
  /**
   * The last ledger at which this entry is live, as returned by the RPC.
   * A value of 0 means the entry is already not live.
   */
  liveUntilLedgerSeq: number;
  /** Storage durability of this entry */
  durability: ContractDataDurability;
  /** The ledger sequence at which this data was fetched (latestLedger from the RPC response) */
  fetchedAtLedger: number;
}

/**
 * What the cache returns when an entry has expired and was Persistent.
 * The caller must submit a RestoreFootprintOperation before reading again.
 */
export interface ArchivedEntryResult {
  entryArchived: true;
  /** The ledger at which the entry expired */
  liveUntilLedgerSeq: number;
  durability: "persistent";
  contractId: string;
  storageKey: string;
}

/**
 * What the cache returns when the key was not found on-chain and
 * `notFoundTtlSeconds > 0` was set.  Callers that only check
 * `result.entryArchived` are unaffected: `notFound: true` is a third
 * member of the union but `entryArchived` is always `false` on it, so
 * existing `if (result.entryArchived)` guards keep compiling unchanged.
 */
export interface NotFoundResult {
  entryArchived: false;
  notFound: true;
}

/**
 * The shape returned by `get()` for a live cache entry.
 * Contains the cached contract data value, its on-chain TTL sequence, and
 * the storage durability. `expiresAt` is an internal wall-clock timestamp
 * used only by the cache tiers and is not part of the public contract.
 *
 * `entryArchived: false` is the discriminant shared with `ArchivedEntryResult`
 * (`true`) and `NotFoundResult` (`false`), so the `get()` / `getOrFetch()`
 * result unions narrow with plain `if` checks and no casts.
 */
export interface CacheEntry<T> {
  /** Live-entry discriminant: always `false` here (`ArchivedEntryResult` uses `true`) */
  entryArchived: false;
  /** The decoded contract data value */
  value: T;
  /** The last ledger at which this entry is live on-chain */
  liveUntilLedgerSeq: number;
  /** Storage durability of this entry */
  durability: ContractDataDurability;
}

/** Discriminated result from getOrFetch */
export type CacheResult<T> = CacheEntry<T> | ArchivedEntryResult | NotFoundResult;

/** Composite key for a Soroban contract state entry */
export interface ContractStateKey {
  /** Soroban contract address (C…) */
  contractId: string;
  /**
   * Storage key — the XDR-encoded ScVal key, typically as a base64 or hex
   * string matching what you passed to getLedgerEntries.
   */
  storageKey: string;
}

/** Typed events emitted by ContractCache for optional observability. */
export type CacheEvent =
  | { type: "l1-hit"; key: string }
  | { type: "l2-hit"; key: string }
  | { type: "miss"; key: string }
  | { type: "fetch"; key: string }
  | { type: "archived-result"; key: string }
  | { type: "redis-error"; key: string; error: unknown }
  | { type: "tracker-error"; key: string; error: unknown };
export interface ContractCacheConfig {
  /** Maximum number of entries in the L1 LRU cache (default: 500) */
  maxSize?: number;
  /** Redis read/write timeout in milliseconds (default: 200) */
  redisTimeoutMs?: number;
  /**
   * Fallback wall-clock TTL in seconds used when liveUntilLedgerSeq cannot be
   * converted (e.g. when avgLedgerCloseSecs is not set). Default: 30 s.
   */
  fallbackTtlSeconds?: number;
  /**
   * Assumed average ledger close time in seconds (default: 5).
   * Used to convert `liveUntilLedgerSeq - currentLedger` into a wall-clock TTL
   * for the L1/L2 backing store.
   */
  avgLedgerCloseSecs?: number;
  /**
   * How often to re-fetch the current ledger sequence from the network
   * in milliseconds (default: 4000 — slightly less than one Soroban ledger).
   */
  ledgerPollIntervalMs?: number;
  /**
   * Wall-clock TTL in seconds for caching "not found" results when the fetch
   * callback returns `null`. Default: `0` (not cached — current behaviour).
   *
   * When greater than 0, `getOrFetch()` stores a not-found marker in L1 and
   * Redis for this many seconds so that repeated requests for a non-existent
   * key do not hit the RPC node on every call.
   *
   * `set()` with a real entry replaces any marker; `delete()` removes it.
   * Expiry is wall-clock only (no ledger-based expiry for markers).
   *
   * @example
   * const cache = new ContractCache({ notFoundTtlSeconds: 60 });
   */
  notFoundTtlSeconds?: number;
  /**
   * Namespace prefix for every Redis key written by this cache instance.
   * Default: `"soroban:"` — matching the historical format
   * `soroban:<contractId>:<storageKey>`.
   *
   * Setting a unique prefix per service lets multiple services share one Redis
   * instance without their entries colliding.
   *
   * @example
   * // Service A
   * const cache = new ContractCache({ keyPrefix: "svc-a:" });
   * // Service B  — same Redis, different namespace
   * const cache = new ContractCache({ keyPrefix: "svc-b:" });
   *
   * @note Redis Cluster: `invalidateContract()` uses `SCAN` which scans only
   * the keyspace of a single Redis node. In a cluster, keys are sharded across
   * nodes, so a single `SCAN` will not find all keys. `invalidateContract()` is
   * not supported in Redis Cluster deployments.
   */
  keyPrefix?: string;
  /** Optional synchronous observer; exceptions thrown by it are swallowed. */
  onCacheEvent?: (event: CacheEvent) => void;
}

// ---------------------------------------------------------------------------
// Internal stored shape
// ---------------------------------------------------------------------------

interface StoredEntry<T> {
  value: T;
  liveUntilLedgerSeq: number;
  durability: ContractDataDurability;
  /** Wall-clock expiry timestamp (ms) — secondary safety net */
  expiresAt: number;
}

/**
 * Sentinel stored in L1/L2 for "not found" results when
 * `notFoundTtlSeconds > 0`. Identified by `notFound: true` so that
 * `get()` can return `NotFoundResult` without a full `StoredEntry`.
 */
interface StoredMarker {
  notFound: true;
  /** Wall-clock expiry timestamp (ms) */
  expiresAt: number;
}

// ---------------------------------------------------------------------------
// LedgerSequenceTracker
// ---------------------------------------------------------------------------

/**
 * Tracks the current Stellar network ledger sequence by periodically calling
 * `getLatestLedger`. The sequence is cached locally for `pollIntervalMs`
 * to avoid a network call on every cache read.
 *
 * The caller provides a `fetchSequence` function so this class has no direct
 * dependency on any particular Stellar SDK version.
 *
 * @example
 * const tracker = new LedgerSequenceTracker(
 *   () => server.getLatestLedger().then(r => r.sequence),
 *   { pollIntervalMs: 4000 }
 * );
 */
export class LedgerSequenceTracker {
  private cachedSequence: number | null = null;
  private lastFetchedAt = 0;
  private readonly pollIntervalMs: number;
  private readonly fetchSequence: () => Promise<number>;
  private inflight: Promise<number> | null = null;

  constructor(fetchSequence: () => Promise<number>, options: { pollIntervalMs?: number } = {}) {
    this.fetchSequence = fetchSequence;
    this.pollIntervalMs = options.pollIntervalMs ?? 4_000;
  }

  /**
   * Returns the current ledger sequence. Re-fetches from the network at most
   * once per `pollIntervalMs`; coalesces concurrent callers onto one request.
   */
  async current(): Promise<number> {
    const now = Date.now();
    if (this.cachedSequence !== null && now - this.lastFetchedAt < this.pollIntervalMs) {
      return this.cachedSequence;
    }

    // Coalesce concurrent fetches
    if (this.inflight) return this.inflight;

    this.inflight = this.fetchSequence()
      .then((seq) => {
        // Only advance — never move the tracked sequence backwards.
        if (this.cachedSequence === null || seq >= this.cachedSequence) {
          this.cachedSequence = seq;
          this.lastFetchedAt = Date.now();
        }
        return this.cachedSequence;
      })
      .finally(() => {
        this.inflight = null;
      });

    return this.inflight;
  }

  /** Force-sets the sequence (useful in tests / when you already have latestLedger from a response) */
  seed(sequence: number): void {
    // Only advance — a stale entry written later must not lower the known ledger.
    if (this.cachedSequence === null || sequence >= this.cachedSequence) {
      this.cachedSequence = sequence;
      this.lastFetchedAt = Date.now();
    }
  }

  /** Returns the last known sequence without a network call. Returns null if never fetched. */
  get lastKnown(): number | null {
    return this.cachedSequence;
  }
}

// ---------------------------------------------------------------------------
// Utilities
// ---------------------------------------------------------------------------

export function encodeContractKey(key: ContractStateKey, keyPrefix = "soroban:"): string {
  return `${keyPrefix}${key.contractId}:${key.storageKey}`;
}

/**
 * Escapes a string for use as a Redis SCAN MATCH glob pattern.
 * Redis glob characters are: `*`, `?`, `[`, `]`, `\`.
 * We escape them with a backslash so a contractId containing these
 * characters does not accidentally match unrelated keys.
 */
export function escapeRedisGlob(str: string): string {
  return str.replace(/[*?[\]\\]/g, "\\$&");
}

// ---------------------------------------------------------------------------
// Tagged serializer — supports BigInt, Uint8Array/Buffer, Date
// ---------------------------------------------------------------------------
//
// Supported value types (recursively, inside plain objects/arrays):
//   - JSON primitives: string, number, boolean, null
//   - BigInt          → tagged as { "$bigint": "<decimal string>" }
//   - Uint8Array/Buffer → tagged as { "$uint8array": "<base64 string>" }
//   - Date            → tagged as { "$date": "<ISO string>" }
//   - Plain objects and arrays (may contain any of the above)
//
// Not supported (throws with the cache key in the message):
//   - Functions, class instances, symbols, circular structures
//
// Back-compat: plain JSON strings written by the old code are parsed
// correctly — JSON.parse returns plain objects/strings/numbers with no tags,
// and the reviver simply passes them through unchanged.

/**
 * Replacer for JSON.stringify: encodes BigInt, Uint8Array/Buffer, and Date.
 *
 * Note: `Date.toJSON()` converts Date to a string before the replacer sees
 * the value, so we recover the original via `this[key]`. JSON.stringify calls
 * the replacer with `this` bound to `{ "": rootValue }` for the root and to
 * the containing object for all nested keys, so `this[key]` always gives the
 * original pre-toJSON value.
 */
function cacheReplacer(this: Record<string, unknown>, key: string, value: unknown): unknown {
  // Always recover the original value before Date.toJSON() runs.
  const original: unknown = this[key];

  if (typeof original === "bigint") {
    return { $bigint: original.toString(10) };
  }
  // Uint8Array and Node.js Buffer both pass `instanceof Uint8Array`.
  if (original instanceof Uint8Array) {
    return { $uint8array: Buffer.from(original).toString("base64") };
  }
  // Recover Date before Date.toJSON() converts it to a string.
  if (original instanceof Date) {
    return { $date: original.toISOString() };
  }
  return value;
}

/** Reviver for JSON.parse: restores BigInt, Uint8Array, and Date from tags. */
function cacheReviver(_key: string, value: unknown): unknown {
  if (value !== null && typeof value === "object" && !Array.isArray(value)) {
    const obj = value as Record<string, unknown>;
    if (typeof obj["$bigint"] === "string") {
      return BigInt(obj["$bigint"]);
    }
    if (typeof obj["$uint8array"] === "string") {
      return new Uint8Array(Buffer.from(obj["$uint8array"], "base64"));
    }
    if (typeof obj["$date"] === "string") {
      return new Date(obj["$date"]);
    }
  }
  return value;
}

/**
 * Serialises a cache value to a JSON string, encoding BigInt, Uint8Array/Buffer,
 * and Date values with type tags so they survive a JSON round-trip.
 *
 * Throws a `TypeError` naming `cacheKey` when the value contains an
 * unsupported type (function, class instance, symbol, circular reference).
 */
export function serializeCacheValue(value: unknown, cacheKey: string): string {
  // Pre-walk to detect functions, symbols, and plain-object class instances
  // before JSON.stringify silently drops them.
  checkSerializable(value, cacheKey);
  try {
    return JSON.stringify(value, cacheReplacer);
  } catch (err) {
    throw new TypeError(
      `ContractCache: cannot serialise value for key "${cacheKey}": ${
        err instanceof Error ? err.message : String(err)
      }`,
      { cause: err }
    );
  }
}

/**
 * Walks a value recursively and throws a TypeError if it contains a type that
 * cannot survive a JSON round-trip via the cache serialiser.
 *
 * Not supported: functions, symbols, and class instances (objects whose
 * prototype is not Object.prototype or null — except for the explicitly tagged
 * types BigInt (primitive), Uint8Array, and Date which the serialiser handles).
 * Circular structures are caught by JSON.stringify later.
 */
function checkSerializable(value: unknown, cacheKey: string, seen = new Set<unknown>()): void {
  if (value === null || value === undefined) return;
  const t = typeof value;
  if (t === "string" || t === "number" || t === "boolean" || t === "bigint") return;
  if (t === "function" || t === "symbol") {
    throw new TypeError(
      `ContractCache: cannot serialise value for key "${cacheKey}": contains a ${t}`
    );
  }
  if (t === "object") {
    // Allow the explicitly supported object types.
    if (value instanceof Uint8Array) return;
    if (value instanceof Date) return;

    // Reject class instances (objects whose prototype is not Object.prototype or null).
    const proto: unknown = Object.getPrototypeOf(value);
    if (proto !== Object.prototype && proto !== null && !Array.isArray(value)) {
      throw new TypeError(
        `ContractCache: cannot serialise value for key "${cacheKey}": contains a class instance (${
          (value).constructor?.name ?? "unknown"
        })`
      );
    }

    // Guard against circular references.
    if (seen.has(value)) {
      throw new TypeError(
        `ContractCache: cannot serialise value for key "${cacheKey}": circular reference detected`
      );
    }
    seen.add(value);

    if (Array.isArray(value)) {
      for (const item of value) checkSerializable(item, cacheKey, seen);
    } else {
      for (const v of Object.values(value as Record<string, unknown>)) {
        checkSerializable(v, cacheKey, seen);
      }
    }
    seen.delete(value);
  }
}

/**
 * Deserialises a JSON string produced by `serializeCacheValue`, restoring
 * BigInt, Uint8Array, and Date values from their type tags.
 *
 * Plain JSON strings written by old code (before this serialiser was added)
 * are parsed correctly — the reviver passes untagged values through unchanged.
 */
export function deserializeCacheValue<T>(raw: string): T {
  return JSON.parse(raw, cacheReviver) as T;
}

function deepClone<T>(value: T): T {
  if (value === null || typeof value !== "object") {
    if (typeof value !== "bigint") return value;
    // BigInt primitives are immutable; return directly.
    return value;
  }
  // Use the tagged serialiser so BigInt, Uint8Array, and Date all survive.
  // We don't have a cache key here (this is an internal utility); use a
  // placeholder — an error from deepClone would surface as a type error at
  // the calling set() layer, which does have the key.
  try {
    return deserializeCacheValue<T>(serializeCacheValue(value, "<internal-clone>"));
  } catch {
    return value;
  }
}

// ---------------------------------------------------------------------------
// L1: In-Memory LRU Cache (stores StoredEntry<unknown>)
// ---------------------------------------------------------------------------

/**
 * In-memory LRU cache with per-entry wall-clock expiry.
 *
 * ## Recency semantics (single, documented rule)
 *
 * A "use" is any operation that touches an entry as a cached value, and every
 * use moves the entry to the most-recently-used (MRU) position:
 *
 * - `get(key)` — reads the entry **and** refreshes recency.
 * - `has(key)` — probes for the entry **and** refreshes recency. A probe is a
 *   use: workloads that mix `has()` checks with `get()` reads protect the
 *   probed entries from eviction the same way reads do.
 * - `set(key, value)` — writes/overwrites the entry and refreshes recency.
 * - `peek(key)` — reads the entry **without** refreshing recency. Use it when
 *   inspection must not influence the eviction order.
 * - `delete(key)` — removes the entry; never refreshes recency.
 *
 * When the cache is at capacity, `set()` evicts the least-recently-used entry,
 * where "least recently used" means least recently touched by `get`, `has`, or
 * `set` — `peek()` deliberately does not count. Any invalidation helper added
 * to this class later (e.g. a prefix-based `deleteByPrefix`) must follow the
 * same rule: removal only, never a recency refresh.
 *
 * Entries whose wall-clock `expiresAt` has passed are treated as absent by
 * every read (`get`, `has`, `peek`) and are removed lazily on first touch.
 */
export class LRUCache<T> {
  private readonly maxSize: number;
  private readonly store: Map<string, T & { expiresAt: number }> = new Map();

  constructor(maxSize: number) {
    if (!Number.isFinite(maxSize) || maxSize < 1)
      throw new RangeError("maxSize must be at least 1");
    this.maxSize = maxSize;
  }

  /** Reads the entry and refreshes its recency (moves it to the MRU position). */
  get(key: string): T | undefined {
    const entry = this.store.get(key);
    if (!entry) return undefined;
    if (Date.now() > entry.expiresAt) {
      this.store.delete(key);
      return undefined;
    }
    // Move to end (MRU)
    this.store.delete(key);
    this.store.set(key, entry);
    return deepClone(entry);
  }

  /** Writes/overwrites the entry and refreshes its recency; evicts the LRU entry at capacity. */
  set(key: string, value: T & { expiresAt: number }): void {
    if (this.store.has(key)) this.store.delete(key);
    if (this.store.size >= this.maxSize) {
      const lruKey: string | undefined = this.store.keys().next().value as string | undefined;
      if (lruKey !== undefined) this.store.delete(lruKey);
    }
    this.store.set(key, value);
  }

  /** Removes the entry. Removal never refreshes recency. */
  delete(key: string): void {
    this.store.delete(key);
  }

  /**
   * Probes for the entry and refreshes its recency, exactly like `get()`.
   * A probe counts as a use: it protects the entry from LRU eviction the
   * same way a read does. Expired entries are reported as absent and removed.
   */
  has(key: string): boolean {
    const entry = this.store.get(key);
    if (!entry) return false;
    if (Date.now() > entry.expiresAt) {
      this.store.delete(key);
      return false;
    }
    // Move to end (MRU) — same touch semantics as get()
    this.store.delete(key);
    this.store.set(key, entry);
    return true;
  }

  /**
   * Reads the entry **without** refreshing its recency — a non-touching peek.
   * Use this when inspection must not influence eviction order. Expired
   * entries are reported as absent and removed lazily.
   */
  peek(key: string): T | undefined {
    const entry = this.store.get(key);
    if (!entry) return undefined;
    if (Date.now() > entry.expiresAt) {
      this.store.delete(key);
      return undefined;
    }
    return deepClone(entry);
  }

  get size(): number {
    return this.store.size;
  }
  clear(): void {
    this.store.clear();
  }

  /**
   * Deletes all entries whose key starts with `prefix` and returns the number
   * removed. Removal never refreshes recency, consistent with `delete()`.
   */
  deleteByPrefix(prefix: string): number {
    let count = 0;
    for (const key of Array.from(this.store.keys())) {
      if (key.startsWith(prefix)) {
        this.store.delete(key);
        count++;
      }
    }
    return count;
  }
}

// ---------------------------------------------------------------------------
// Cache Stampede Lock
// ---------------------------------------------------------------------------

class StampedeLock {
  private readonly locks: Map<string, Promise<unknown>> = new Map();

  async coalesce<T>(key: string, compute: () => Promise<T>): Promise<T> {
    const existing = this.locks.get(key) as Promise<T> | undefined;
    if (existing) return existing;
    const promise = compute().finally(() => this.locks.delete(key));
    this.locks.set(key, promise);
    return promise;
  }
}

// ---------------------------------------------------------------------------
// Main: ContractCache
// ---------------------------------------------------------------------------

/**
 * Ledger-sequence-aware two-tier cache (LRU memory + Redis) for Soroban
 * contract state reads.
 *
 * On every read the cache checks `liveUntilLedgerSeq` against the current
 * network ledger. If the entry has expired:
 *   - Persistent: returns `{ entryArchived: true }` — caller must restore.
 *   - Temporary:  returns a cache miss — caller can refetch (but the value is
 *                 gone on-chain; the refetch will return not-found).
 *
 * @example
 * const tracker = new LedgerSequenceTracker(
 *   () => server.getLatestLedger().then(r => r.sequence)
 * );
 * const cache = new ContractCache({ maxSize: 500 }, null, tracker);
 *
 * const result = await cache.getOrFetch(
 *   { contractId: "CXXX", storageKey: "balance_key_base64" },
 *   async () => {
 *     const resp = await server.getLedgerEntries(ledgerKey);
 *     const entry = resp.entries[0];
 *     return {
 *       value:               decodeScVal(entry.xdr),
 *       liveUntilLedgerSeq: entry.liveUntilLedgerSeq,
 *       durability:         "persistent",
 *       fetchedAtLedger:    resp.latestLedger,
 *     };
 *   }
 * );
 *
 * if (result.entryArchived) {
 *   // Submit RestoreFootprintOperation, then retry
 * } else {
 *   console.log(result.value);
 * }
 */
export class ContractCache {
  private readonly l1: LRUCache<StoredEntry<unknown> | StoredMarker>;
  private readonly redis: Redis | null;
  private readonly redisTimeoutMs: number;
  private readonly fallbackTtl: number;
  private readonly avgLedgerCloseSecs: number;
  private readonly notFoundTtl: number;
  private readonly keyPrefix: string;
  private readonly onCacheEvent?: (event: CacheEvent) => void;
  private readonly stampede: StampedeLock;
  readonly ledgerTracker: LedgerSequenceTracker | null;

  constructor(
    config: ContractCacheConfig = {},
    redis: Redis | null = null,
    ledgerTracker: LedgerSequenceTracker | null = null
  ) {
    // Validate numeric config values up front so a bad value fails loudly
    // instead of silently disabling LRU eviction, breaking Redis reads, or
    // collapsing ledger-derived TTLs.
    if (config.maxSize !== undefined) {
      if (!Number.isInteger(config.maxSize) || config.maxSize < 1) {
        throw new TypeError(
          `ContractCacheConfig.maxSize must be an integer >= 1, got ${config.maxSize}`
        );
      }
    }
    if (config.redisTimeoutMs !== undefined) {
      if (
        typeof config.redisTimeoutMs !== "number" ||
        !Number.isFinite(config.redisTimeoutMs) ||
        config.redisTimeoutMs <= 0
      ) {
        throw new TypeError(
          `ContractCacheConfig.redisTimeoutMs must be a finite number > 0, got ${config.redisTimeoutMs}`
        );
      }
    }
    if (config.fallbackTtlSeconds !== undefined) {
      if (
        typeof config.fallbackTtlSeconds !== "number" ||
        !Number.isFinite(config.fallbackTtlSeconds) ||
        config.fallbackTtlSeconds < 1
      ) {
        throw new TypeError(
          `ContractCacheConfig.fallbackTtlSeconds must be a finite number >= 1, got ${config.fallbackTtlSeconds}`
        );
      }
    }
    if (config.avgLedgerCloseSecs !== undefined) {
      if (
        typeof config.avgLedgerCloseSecs !== "number" ||
        !Number.isFinite(config.avgLedgerCloseSecs) ||
        config.avgLedgerCloseSecs <= 0
      ) {
        throw new TypeError(
          `ContractCacheConfig.avgLedgerCloseSecs must be a finite number > 0, got ${config.avgLedgerCloseSecs}`
        );
      }
    }
    if (config.ledgerPollIntervalMs !== undefined) {
      if (
        typeof config.ledgerPollIntervalMs !== "number" ||
        !Number.isFinite(config.ledgerPollIntervalMs) ||
        config.ledgerPollIntervalMs < 1
      ) {
        throw new TypeError(
          `ContractCacheConfig.ledgerPollIntervalMs must be a finite number >= 1, got ${config.ledgerPollIntervalMs}`
        );
      }
    }

    this.l1 = new LRUCache<StoredEntry<unknown> | StoredMarker>(config.maxSize ?? 500);
    this.redis = redis;
    this.redisTimeoutMs = config.redisTimeoutMs ?? 200;
    this.fallbackTtl = config.fallbackTtlSeconds ?? 30;
    this.avgLedgerCloseSecs = config.avgLedgerCloseSecs ?? 5;
    this.notFoundTtl = config.notFoundTtlSeconds ?? 0;
    this.keyPrefix = config.keyPrefix ?? "soroban:";
    this.onCacheEvent = config.onCacheEvent;
    this.stampede = new StampedeLock();
    this.ledgerTracker = ledgerTracker;
  }

  private _emitCacheEvent(event: CacheEvent): void {
    try {
      this.onCacheEvent?.(event);
    } catch {
      /* Observability must not affect cache behaviour. */
    }
  }

  // ---------------------------------------------------------------------------
  // Private: ledger-aware expiry check
  // ---------------------------------------------------------------------------

  /**
   * Checks a stored entry against the current ledger sequence.
   * Returns:
   *   - `"live"` — the entry is still live on-chain
   *   - `"archived"` — expired persistent entry (needs RestoreFootprintOp)
   *   - `"expired"` — expired temporary entry (gone permanently)
   *   - `"unknown"` — no ledger tracker, fall back to wall-clock TTL
   */
  private async _checkLiveness(
    entry: StoredEntry<unknown>,
    cacheKey: string
  ): Promise<"live" | "archived" | "expired" | "unknown"> {
    if (!this.ledgerTracker) return "unknown";

    let currentLedger: number;
    try {
      currentLedger = await this.ledgerTracker.current();
    } catch (error) {
      this._emitCacheEvent({ type: "tracker-error", key: cacheKey, error });
      // Network unavailable — fall back to wall-clock TTL
      return "unknown";
    }

    if (entry.liveUntilLedgerSeq === 0 || currentLedger > entry.liveUntilLedgerSeq) {
      return entry.durability === "persistent" ? "archived" : "expired";
    }

    return "live";
  }

  /**
   * Converts `liveUntilLedgerSeq` into a wall-clock TTL for L1/L2 storage.
   * Uses the known current ledger if available, otherwise uses fetchedAtLedger.
   *
   * Returns 0 when the entry is already at or past expiry — callers must not
   * cache a 0-TTL entry.
   */
  private _toWallClockTtl(liveUntilLedgerSeq: number, fetchedAtLedger: number): number {
    if (liveUntilLedgerSeq === 0) return 0;

    const currentLedger = this.ledgerTracker?.lastKnown ?? fetchedAtLedger;

    const ledgersRemaining = Math.max(0, liveUntilLedgerSeq - currentLedger);
    if (ledgersRemaining === 0) return 0;

    const wallClockSecs = ledgersRemaining * this.avgLedgerCloseSecs;
    // Never cache for less than 1 second when there are ledgers remaining
    return Math.max(wallClockSecs, 1);
  }

  // ---------------------------------------------------------------------------
  // Core get/set
  // ---------------------------------------------------------------------------

  /**
   * Reads a Soroban contract state entry from the cache.
   *
   * Returns:
   * - `CacheEntry<T>` (`entryArchived: false`, plus `value`,
   *   `liveUntilLedgerSeq`, `durability`) if a live entry is cached
   * - `undefined` if not in cache or wall-clock expired (standard miss)
   * - `ArchivedEntryResult` (`entryArchived: true`) if the on-chain ledger
   *   sequence has passed `liveUntilLedgerSeq` for a **persistent** entry
   * - `NotFoundResult` (`entryArchived: false`, `notFound: true`) if a
   *   not-found marker is cached
   *
   * Narrow the union with `result.entryArchived` and `"notFound" in result` —
   * no casts are needed.
   *
   * Temporary entries that have expired are treated as a plain miss.
   */
  async get<T>(
    key: ContractStateKey
  ): Promise<CacheEntry<T> | ArchivedEntryResult | NotFoundResult | undefined> {
    const cacheKey = encodeContractKey(key, this.keyPrefix);

    // --- L1 ---
    const l1Raw = this.l1.get(cacheKey);
    if (l1Raw !== undefined) {
      // Not-found marker
      if ("notFound" in l1Raw) {
        this._emitCacheEvent({ type: "l1-hit", key: cacheKey });
        return { entryArchived: false, notFound: true };
      }
      const l1Entry = l1Raw as StoredEntry<T>;
      const liveness = await this._checkLiveness(l1Entry, cacheKey);
      if (liveness === "archived") {
        this._emitCacheEvent({ type: "archived-result", key: cacheKey });
        this.l1.delete(cacheKey);
        return {
          entryArchived: true,
          liveUntilLedgerSeq: l1Entry.liveUntilLedgerSeq,
          durability: "persistent",
          contractId: key.contractId,
          storageKey: key.storageKey,
        };
      }
      if (liveness === "expired") {
        this.l1.delete(cacheKey);
        return undefined;
      }
      // "live" or "unknown" (wall-clock TTL still valid) → serve from cache
      this._emitCacheEvent({ type: "l1-hit", key: cacheKey });
      return {
        entryArchived: false,
        value: l1Entry.value,
        liveUntilLedgerSeq: l1Entry.liveUntilLedgerSeq,
        durability: l1Entry.durability,
      } satisfies CacheEntry<T>;
    }

    // --- L2 (Redis) ---
    if (this.redis) {
      try {
        const raw = await this._redisGetWithTimeout(cacheKey);
        if (raw !== null && raw !== undefined) {
          const stored = deserializeCacheValue<StoredEntry<T> & { wallClockTtl: number }>(raw);
          const liveness = await this._checkLiveness(stored, cacheKey);
          if (liveness === "archived") {
            this._emitCacheEvent({ type: "archived-result", key: cacheKey });
            void this._redisWithTimeout(() => this.redis!.del(cacheKey)).catch((error: unknown) =>
              this._emitCacheEvent({ type: "redis-error", key: cacheKey, error })
            );
            return {
              entryArchived: true,
              liveUntilLedgerSeq: stored.liveUntilLedgerSeq,
              durability: "persistent",
              contractId: key.contractId,
              storageKey: key.storageKey,
            };
          }
          if (liveness === "expired") {
            void this._redisWithTimeout(() => this.redis!.del(cacheKey)).catch((error: unknown) =>
              this._emitCacheEvent({ type: "redis-error", key: cacheKey, error })
            );
            return undefined;
          }
          // Back-fill L1
          this._emitCacheEvent({ type: "l2-hit", key: cacheKey });
          const entry: StoredEntry<T> = {
            value: stored.value,
            liveUntilLedgerSeq: stored.liveUntilLedgerSeq,
            durability: stored.durability,
            expiresAt: stored.expiresAt,
          };
          this.l1.set(cacheKey, { ...entry, expiresAt: entry.expiresAt });
          return {
            entryArchived: false,
            value: entry.value,
            liveUntilLedgerSeq: entry.liveUntilLedgerSeq,
            durability: entry.durability,
          } satisfies CacheEntry<T>;
        }
      } catch (error) {
        this._emitCacheEvent({ type: "redis-error", key: cacheKey, error });
        // Redis unavailable — degrade gracefully
      }
    }

    this._emitCacheEvent({ type: "miss", key: cacheKey });
    return undefined;
  }

  /**
   * Stores a Soroban RPC entry result in L1 and L2.
   * The wall-clock TTL is derived from `liveUntilLedgerSeq` so local expiry
   * tracks the on-chain TTL.
   *
   * Entries with `liveUntilLedgerSeq === 0` and `durability === "temporary"`
   * are not stored (already gone on-chain, no restore path).
   * Persistent entries with `liveUntilLedgerSeq === 0` are stored with the
   * fallback TTL so that a subsequent `get()` can return `ArchivedEntryResult`.
   *
   * If a not-found marker exists for this key, `set()` replaces it.
   */
  async set<T>(key: ContractStateKey, entry: SorobanEntryResult<T>): Promise<void> {
    const cacheKey = encodeContractKey(key, this.keyPrefix);
    const wallClockTtl = this._toWallClockTtl(entry.liveUntilLedgerSeq, entry.fetchedAtLedger);

    // For persistent entries with liveUntilLedgerSeq === 0, the RPC has
    // signalled the entry is already archived. Store it briefly so that a
    // subsequent get() can return ArchivedEntryResult instead of a plain miss.
    const alreadyArchived = entry.liveUntilLedgerSeq === 0 && entry.durability === "persistent";

    // Don't cache entries that are already expired (except archived persistent ones)
    if (wallClockTtl === 0 && !alreadyArchived) return;

    // For already-archived entries wallClockTtl is 0; use fallbackTtl so the
    // entry survives in L1 long enough for get() to return ArchivedEntryResult.
    const effectiveTtl = wallClockTtl === 0 ? this.fallbackTtl : wallClockTtl;
    const expiresAt = Date.now() + effectiveTtl * 1000;

    // Seed the ledger tracker with the RPC-returned latestLedger so we don't
    // need an extra getLatestLedger call immediately after a fetch.
    this.ledgerTracker?.seed(entry.fetchedAtLedger);

    const stored: StoredEntry<T> = {
      value: entry.value,
      liveUntilLedgerSeq: entry.liveUntilLedgerSeq,
      durability: entry.durability,
      expiresAt,
    };

    // Validate the value is serialisable before writing to either tier.
    // serializeCacheValue throws a TypeError naming the cache key for unsupported
    // types (functions, class instances, circular refs).
    const serializedPayload = serializeCacheValue({ ...stored, wallClockTtl }, cacheKey);

    this.l1.set(cacheKey, { ...stored, expiresAt });

    if (this.redis) {
      try {
        await this._redisSetWithTimeout(cacheKey, serializedPayload, wallClockTtl);
      } catch (err) {
        if (err instanceof TypeError && err.message.startsWith("ContractCache: cannot serialise")) {
          throw err;
        }
        // Other Redis errors are non-fatal; L1 is the local source of truth.
        this._emitCacheEvent({ type: "redis-error", key: cacheKey, error: err });
      }
    }
  }

  /** Deletes a contract state entry from both L1 and L2. */
  async delete(key: ContractStateKey): Promise<void> {
    const cacheKey = encodeContractKey(key, this.keyPrefix);
    this.l1.delete(cacheKey);
    if (this.redis) {
      try {
        await this._redisWithTimeout(() => this.redis!.del(cacheKey));
      } catch (error) {
        this._emitCacheEvent({ type: "redis-error", key: cacheKey, error });
      }
    }
  }

  /**
   * Removes all cached entries for `contractId` from L1 and Redis.
   *
   * Returns the total number of entries removed (L1 count + Redis count; an
   * entry present in both tiers is counted twice).
   *
   * L1 is always cleared synchronously. Redis is scanned with SCAN/MATCH in
   * batches of `count` (default 100) and unlinked with UNLINK (non-blocking
   * delete). Redis failures are tolerated — L1 is still cleared and the
   * removed L1 count is still returned.
   *
   * **Redis Cluster note:** `SCAN` on a single Redis node only covers that
   * node's keyspace. In a cluster, keys are sharded across nodes, so
   * `invalidateContract()` will not find all keys. It is not supported in
   * Redis Cluster deployments.
   *
   * @param contractId The Soroban contract address (C…) to invalidate.
   * @param scanCount  SCAN COUNT hint per cursor page (default: 100).
   * @returns Total entries removed across L1 and Redis.
   */
  async invalidateContract(contractId: string, scanCount = 100): Promise<number> {
    // The prefix for all keys belonging to this contract is:
    //   <keyPrefix><contractId>:
    const contractPrefix = `${this.keyPrefix}${contractId}:`;

    // --- L1: iterate in-memory map, delete all keys with this prefix ---
    const l1Removed = this.l1.deleteByPrefix(contractPrefix);

    // --- L2: Redis SCAN + UNLINK ---
    if (!this.redis) return l1Removed;

    const matchPattern = `${escapeRedisGlob(this.keyPrefix)}${escapeRedisGlob(contractId)}:*`;
    let redisRemoved = 0;
    let cursor = "0";

    try {
      // Collect all matching keys first across all cursor pages, then
      // unlink in one batch. This avoids cursor instability when keys are
      // deleted mid-scan and matches the behaviour of redis-cli --scan.
      const toDelete: string[] = [];
      do {
        let keys: string[];
        [cursor, keys] = await this._redisWithTimeout(() =>
          this.redis!.scan(cursor, "MATCH", matchPattern, "COUNT", scanCount)
        );
        toDelete.push(...keys);
      } while (cursor !== "0");

      if (toDelete.length > 0) {
        await this._redisWithTimeout(() => this.redis!.unlink(...toDelete));
        redisRemoved = toDelete.length;
      }
    } catch (error) {
      this._emitCacheEvent({ type: "redis-error", key: contractPrefix, error });
      // Redis failure is non-fatal — L1 has already been cleared.
    }

    return l1Removed + redisRemoved;
  }

  /**
   * Returns a cached value or fetches it on miss — stampede-safe.
   *
   * The `fetch` function must return either:
   * - A `SorobanEntryResult<T>` with `liveUntilLedgerSeq`, `durability`, and
   *   `fetchedAtLedger` populated from the RPC response, or
   * - `null` to signal "not found on-chain". When `notFoundTtlSeconds > 0`,
   *   a not-found marker is cached for that many seconds so repeated requests
   *   for the same non-existent key skip the RPC. When `notFoundTtlSeconds` is
   *   0 (default), the null result is returned but not cached.
   *
   * Returns `CacheResult<T>`:
   * - `{ entryArchived: false, value: T }` — live value (from cache or fresh fetch)
   * - `ArchivedEntryResult` — entry has expired and was persistent; restore required
   *
   * After calling `fetch()`, the same liveness rule as `_checkLiveness()` is
   * applied to the freshly-fetched entry using `fetchedAtLedger` as the
   * reference ledger:
   * - Persistent and not live (liveUntilLedgerSeq === 0, or fetchedAtLedger >
   *   liveUntilLedgerSeq) → the entry is stored so a later `get()` can return
   *   `ArchivedEntryResult`, and this call returns `ArchivedEntryResult`.
   * - Temporary and not live → the entry is not cached (it is gone on-chain
   *   and cannot be restored), and this call returns a `CacheEntry<T>`
   *   carrying the freshly-fetched value so the caller receives it even
   *   though it is already expired. The entry is not cached to avoid serving
   *   stale data to future callers.
   */
  async getOrFetch<T>(
    key: ContractStateKey,
    fetch: () => Promise<SorobanEntryResult<T> | null>
  ): Promise<CacheResult<T>> {
    const cached = await this.get<T>(key);
    // get() returns CacheEntry<T> | ArchivedEntryResult | NotFoundResult — the
    // same union as CacheResult<T>, so a cached hit can be returned as-is.
    if (cached !== undefined) return cached;

    const cacheKey = encodeContractKey(key, this.keyPrefix);
    return this.stampede.coalesce(cacheKey, async () => {
      // Double-check after acquiring lock
      const rechecked = await this.get<T>(key);
      if (rechecked !== undefined) return rechecked;

      this._emitCacheEvent({ type: "fetch", key: cacheKey });
      const entry = await fetch();

      // Handle not-found result from fetch
      if (entry === null) {
        if (this.notFoundTtl > 0) {
          const marker: StoredMarker = {
            notFound: true,
            expiresAt: Date.now() + this.notFoundTtl * 1000,
          };
          this.l1.set(cacheKey, marker);
          if (this.redis) {
            void this._redisWithTimeout(() =>
              this.redis!.set(cacheKey, JSON.stringify(marker), "EX", this.notFoundTtl)
            ).catch(() => {});
          }
        }
        return { entryArchived: false, notFound: true } satisfies NotFoundResult;
      }

      // Apply the same liveness rule as _checkLiveness() to the fetched entry,
      // using fetchedAtLedger as the reference ledger sequence (the ledger the
      // RPC returned this data at).
      const isNotLive =
        entry.liveUntilLedgerSeq === 0 || entry.fetchedAtLedger > entry.liveUntilLedgerSeq;

      if (isNotLive && entry.durability === "persistent") {
        this._emitCacheEvent({ type: "archived-result", key: cacheKey });
        // Store the archived entry so a later get() can return ArchivedEntryResult
        // instead of a plain miss.  set() handles liveUntilLedgerSeq === 0 for
        // persistent entries by using the fallback TTL.
        await this.set(key, entry);
        return {
          entryArchived: true,
          liveUntilLedgerSeq: entry.liveUntilLedgerSeq,
          durability: "persistent",
          contractId: key.contractId,
          storageKey: key.storageKey,
        } satisfies ArchivedEntryResult;
      }

      if (isNotLive && entry.durability === "temporary") {
        // Temporary entries that are already expired are gone on-chain.
        // Do not cache them — there is no restore path and future callers
        // should not receive stale data from the cache.
        return {
          entryArchived: false,
          value: entry.value,
          liveUntilLedgerSeq: entry.liveUntilLedgerSeq,
          durability: entry.durability,
        } satisfies CacheEntry<T>;
      }

      // Entry is live — store and return.
      await this.set(key, entry);
      return {
        entryArchived: false,
        value: entry.value,
        liveUntilLedgerSeq: entry.liveUntilLedgerSeq,
        durability: entry.durability,
      } satisfies CacheEntry<T>;
    });
  }

  clearL1(): void {
    this.l1.clear();
  }
  get l1Size(): number {
    return this.l1.size;
  }

  // ---------------------------------------------------------------------------
  // Private Redis helpers
  // ---------------------------------------------------------------------------

  private _redisGetWithTimeout(key: string): Promise<string | null> {
    return this._redisWithTimeout(() => this.redis!.get(key));
  }

  private _redisSetWithTimeout(
    key: string,
    value: string,
    ttlSeconds: number
  ): Promise<string | null> {
    return this._redisWithTimeout(() =>
      this.redis!.set(key, value, "EX", Math.max(1, Math.ceil(ttlSeconds)))
    );
  }

  private _redisWithTimeout<T>(fn: () => Promise<T>): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("Redis timeout")), this.redisTimeoutMs);
      fn().then(
        (value) => {
          clearTimeout(timer);
          resolve(value);
        },
        (err: unknown) => {
          clearTimeout(timer);
          reject(err instanceof Error ? err : new Error(String(err)));
        }
      );
    });
  }
}
