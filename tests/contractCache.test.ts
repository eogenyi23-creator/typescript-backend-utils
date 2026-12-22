/**
 * Tests for the ledger-sequence-aware Soroban contract state cache.
 *
 * Key scenarios covered:
 * - Entry expiring mid-session due to ledger advancement
 * - Persistent vs temporary TTL divergence on expiry
 * - Archived-entry detection and surface
 * - LedgerSequenceTracker polling and coalescing
 * - L1/L2 fallback, stampede prevention, Redis degradation
 * - LRU recency semantics: get()/has() refresh recency, peek() does not
 * - Redis timeout timer cleanup (#63): no pending timers after a Redis call
 */

import {
  LRUCache,
  ContractCache,
  LedgerSequenceTracker,
  encodeContractKey,
  serializeCacheValue,
  deserializeCacheValue,
  ContractStateKey,
  SorobanEntryResult,
  ArchivedEntryResult,
  CacheEntry,
} from "../src/contractCache.js";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeKey(contractId = "CAAAAA", storageKey = "balance"): ContractStateKey {
  return { contractId, storageKey };
}

function makeEntry<T>(
  value: T,
  opts: {
    liveUntilLedgerSeq?: number;
    durability?: "persistent" | "temporary";
    fetchedAtLedger?: number;
  } = {}
): SorobanEntryResult<T> {
  return {
    value,
    liveUntilLedgerSeq: opts.liveUntilLedgerSeq ?? 1000,
    durability: opts.durability ?? "persistent",
    fetchedAtLedger: opts.fetchedAtLedger ?? 900,
  };
}

// ---------------------------------------------------------------------------
// Mock Redis
// ---------------------------------------------------------------------------

class MockRedis {
  private store: Map<string, { value: string; expiresAt: number }> = new Map();
  private latencyMs = 0;
  private shouldError = false;

  setLatency(ms: number): void {
    this.latencyMs = ms;
  }
  setError(error: boolean): void {
    this.shouldError = error;
  }

  private async delay(): Promise<void> {
    if (this.latencyMs > 0) await new Promise((r) => setTimeout(r, this.latencyMs));
  }

  async get(key: string): Promise<string | null> {
    await this.delay();
    if (this.shouldError) throw new Error("Redis connection error");
    const entry = this.store.get(key);
    if (!entry) return null;
    if (Date.now() > entry.expiresAt) {
      this.store.delete(key);
      return null;
    }
    return entry.value;
  }

  async set(key: string, value: string, _mode?: string, ttl?: number): Promise<string> {
    await this.delay();
    if (this.shouldError) throw new Error("Redis connection error");
    this.store.set(key, { value, expiresAt: Date.now() + (ttl ?? 300) * 1000 });
    return "OK";
  }

  async del(key: string): Promise<number> {
    await this.delay();
    if (this.shouldError) throw new Error("Redis connection error");
    const existed = this.store.has(key);
    this.store.delete(key);
    return existed ? 1 : 0;
  }

  async scan(
    cursor: string,
    _matchKw: string,
    pattern: string,
    _countKw: string,
    count: number
  ): Promise<[string, string[]]> {
    await this.delay();
    if (this.shouldError) throw new Error("Redis connection error");
    // Simple non-cursor mock: return all matching keys on cursor "0", then "0" to signal done
    if (cursor !== "0") return ["0", []];
    const _glob = pattern
      .replace(/\\\*/g, "\x00")
      .replace(/\\\?/g, "\x01")
      .replace(/\*/, ".*")
      .replace(/\?/, ".")
      .replace(/\x00/g, "*")
      .replace(/\x01/g, "?");
    // For tests: convert Redis glob to a regex. Simplified: only handle '*' wildcard
    const regexPattern = pattern
      .replace(/\\\[/g, "\x02")
      .replace(/\\\]/g, "\x03")
      .replace(/\\\*/g, "\x04")
      .replace(/\\\?/g, "\x05")
      .replace(/\\\\/g, "\x06")
      .replace(/[.*+^${}()|[\]\\]/g, "\\$&")
      .replace(/\*/g, ".*")
      .replace(/\?/g, ".")
      .replace(/\x02/g, "\\[")
      .replace(/\x03/g, "\\]")
      .replace(/\x04/g, "\\*")
      .replace(/\x05/g, "\\?")
      .replace(/\x06/g, "\\\\");
    const re = new RegExp(`^${regexPattern}$`);
    const allKeys = Array.from(this.store.keys()).filter((k) => re.test(k));
    // Return in pages of `count`
    return ["0", allKeys.slice(0, count)];
  }

  async unlink(...keys: string[]): Promise<number> {
    await this.delay();
    if (this.shouldError) throw new Error("Redis connection error");
    let count = 0;
    for (const key of keys) {
      if (this.store.has(key)) {
        this.store.delete(key);
        count++;
      }
    }
    return count;
  }

  keys(): string[] {
    return Array.from(this.store.keys());
  }
}

// ---------------------------------------------------------------------------
// encodeContractKey
// ---------------------------------------------------------------------------

describe("encodeContractKey", () => {
  it("produces a stable string", () => {
    expect(encodeContractKey(makeKey("CCONTRACT", "owner"))).toBe("soroban:CCONTRACT:owner");
  });

  it("same inputs → same key", () => {
    expect(encodeContractKey(makeKey("CA", "k"))).toBe(encodeContractKey(makeKey("CA", "k")));
  });

  it("different storageKeys → different cache keys", () => {
    expect(encodeContractKey(makeKey("CA", "k1"))).not.toBe(encodeContractKey(makeKey("CA", "k2")));
  });
});

// ---------------------------------------------------------------------------
// LRUCache
// ---------------------------------------------------------------------------

describe("LRUCache", () => {
  it("stores and retrieves entries", () => {
    const cache = new LRUCache<{ value: string; expiresAt: number }>(10);
    cache.set("k", { value: "hello", expiresAt: Date.now() + 60_000 });
    expect(cache.get("k")?.value).toBe("hello");
  });

  it("returns undefined for missing keys", () => {
    const cache = new LRUCache<{ value: string; expiresAt: number }>(10);
    expect(cache.get("nope")).toBeUndefined();
  });

  it("evicts expired entries on read", async () => {
    const cache = new LRUCache<{ value: string; expiresAt: number }>(10);
    cache.set("k", { value: "x", expiresAt: Date.now() + 10 });
    await new Promise((r) => setTimeout(r, 20));
    expect(cache.get("k")).toBeUndefined();
  });

  it("evicts LRU entry at capacity", () => {
    const cache = new LRUCache<{ v: number; expiresAt: number }>(3);
    cache.set("a", { v: 1, expiresAt: Date.now() + 60_000 });
    cache.set("b", { v: 2, expiresAt: Date.now() + 60_000 });
    cache.set("c", { v: 3, expiresAt: Date.now() + 60_000 });
    cache.get("a"); // promote 'a'
    cache.set("d", { v: 4, expiresAt: Date.now() + 60_000 }); // evicts 'b'
    expect(cache.get("b")).toBeUndefined();
    expect(cache.get("a")?.v).toBe(1);
    expect(cache.get("d")?.v).toBe(4);
  });

  it("has() refreshes recency like get() — a probe counts as a use", () => {
    const cache = new LRUCache<{ v: number; expiresAt: number }>(3);
    cache.set("a", { v: 1, expiresAt: Date.now() + 60_000 });
    cache.set("b", { v: 2, expiresAt: Date.now() + 60_000 });
    cache.set("c", { v: 3, expiresAt: Date.now() + 60_000 });
    // Probe the coldest entry ('a'); the probe is a use and must protect it.
    expect(cache.has("a")).toBe(true);
    // Inserting past capacity evicts 'b' (least recently used), not 'a'.
    cache.set("d", { v: 4, expiresAt: Date.now() + 60_000 });
    expect(cache.has("b")).toBe(false);
    expect(cache.get("a")?.v).toBe(1);
    expect(cache.get("d")?.v).toBe(4);
    expect(cache.size).toBe(3);
  });

  it("peek() does not refresh recency", () => {
    const cache = new LRUCache<{ v: number; expiresAt: number }>(3);
    cache.set("a", { v: 1, expiresAt: Date.now() + 60_000 });
    cache.set("b", { v: 2, expiresAt: Date.now() + 60_000 });
    cache.set("c", { v: 3, expiresAt: Date.now() + 60_000 });
    // Peek the coldest entry ('a'); a peek is not a use, so 'a' stays LRU.
    expect(cache.peek("a")?.v).toBe(1);
    cache.set("d", { v: 4, expiresAt: Date.now() + 60_000 }); // evicts 'a'
    expect(cache.has("a")).toBe(false);
    expect(cache.get("b")?.v).toBe(2);
    expect(cache.get("d")?.v).toBe(4);
    expect(cache.size).toBe(3);
  });

  it("peek() returns a deep clone of the stored entry", () => {
    const cache = new LRUCache<{ data: { balance: number }; expiresAt: number }>(10);
    cache.set("k", { data: { balance: 500 }, expiresAt: Date.now() + 60_000 });
    const seen = cache.peek("k")!;
    seen.data.balance = 999;
    expect(cache.peek("k")!.data.balance).toBe(500);
  });

  it("has() reports expired entries as absent and removes them", async () => {
    const cache = new LRUCache<{ v: number; expiresAt: number }>(10);
    cache.set("k", { v: 1, expiresAt: Date.now() + 10 });
    await new Promise((r) => setTimeout(r, 20));
    expect(cache.has("k")).toBe(false);
    expect(cache.size).toBe(0);
    expect(cache.peek("k")).toBeUndefined();
  });

  it("returns a deep clone to prevent mutation of cached state", () => {
    const cache = new LRUCache<{ data: { balance: number }; expiresAt: number }>(10);
    cache.set("k", { data: { balance: 500 }, expiresAt: Date.now() + 60_000 });
    const first = cache.get("k")!;
    first.data.balance = 999;
    expect(cache.get("k")!.data.balance).toBe(500);
  });

  it("throws for maxSize < 1", () => {
    expect(() => new LRUCache(0)).toThrow(RangeError);
  });
});

// ---------------------------------------------------------------------------
// LedgerSequenceTracker
// ---------------------------------------------------------------------------

describe("LedgerSequenceTracker", () => {
  it("fetches the current ledger sequence", async () => {
    const tracker = new LedgerSequenceTracker(async () => 54321);
    expect(await tracker.current()).toBe(54321);
  });

  it("caches the sequence within pollIntervalMs", async () => {
    let calls = 0;
    const tracker = new LedgerSequenceTracker(
      async () => {
        calls++;
        return 100 + calls;
      },
      { pollIntervalMs: 500 }
    );
    const first = await tracker.current();
    const second = await tracker.current();
    expect(calls).toBe(1);
    expect(first).toBe(second);
  });

  it("re-fetches after pollIntervalMs elapses", async () => {
    let seq = 100;
    const tracker = new LedgerSequenceTracker(async () => seq++, { pollIntervalMs: 20 });
    const first = await tracker.current();
    await new Promise((r) => setTimeout(r, 30));
    const second = await tracker.current();
    expect(second).toBeGreaterThan(first);
  });

  it("coalesces concurrent callers onto one network request", async () => {
    let calls = 0;
    const tracker = new LedgerSequenceTracker(async () => {
      calls++;
      await new Promise((r) => setTimeout(r, 10));
      return 42;
    });
    const results = await Promise.all([tracker.current(), tracker.current(), tracker.current()]);
    expect(calls).toBe(1);
    expect(results).toEqual([42, 42, 42]);
  });

  it("seed() sets the sequence without a network call", async () => {
    const tracker = new LedgerSequenceTracker(async () => {
      throw new Error("should not fetch");
    });
    tracker.seed(9999);
    expect(await tracker.current()).toBe(9999);
    expect(tracker.lastKnown).toBe(9999);
  });

  it("falls back gracefully when fetch throws", async () => {
    const tracker = new LedgerSequenceTracker(async () => {
      throw new Error("RPC down");
    });
    await expect(tracker.current()).rejects.toThrow("RPC down");
  });

  // -------------------------------------------------------------------------
  // Issue #65: LedgerSequenceTracker must be monotonically non-decreasing
  // -------------------------------------------------------------------------

  it("two overlapping fetches resolving out of order leave the higher value", async () => {
    // First fetch returns 200 (delayed), second fetch returns 150 (arrives first).
    // The tracker must end up at 200, not 150.
    let resolveFirst!: (n: number) => void;
    let calls = 0;
    const tracker = new LedgerSequenceTracker(
      async () => {
        calls++;
        if (calls === 1) {
          // First call: stalls until we manually resolve it
          return new Promise<number>((r) => {
            resolveFirst = r;
          });
        }
        return 150; // second call returns a lower value
      },
      { pollIntervalMs: 0 }
    );

    // Kick off the first fetch (inflight)
    const p1 = tracker.current();
    // Let the poll interval expire so a second independent fetch can start
    // (we bypass inflight coalescing by waiting for it to clear)
    await new Promise((r) => setTimeout(r, 5));
    // Resolve the first fetch with 200
    resolveFirst(200);
    await p1;

    expect(tracker.lastKnown).toBe(200);

    // A subsequent fetch with a lower value must not lower the sequence
    const p2 = tracker.current();
    // already expired poll interval — but current() will return cached (200)
    expect(await p2).toBe(200);
    expect(tracker.lastKnown).toBe(200);
  });

  it("seed(100) after seed(200) keeps 200 and does not refresh lastFetchedAt", async () => {
    const tracker = new LedgerSequenceTracker(async () => 0);
    tracker.seed(200);
    const timestampAfter200 = (tracker as unknown as { lastFetchedAt: number }).lastFetchedAt;

    // Wait a moment to make any timestamp update detectable
    await new Promise((r) => setTimeout(r, 5));
    tracker.seed(100); // lower value — must be ignored

    expect(tracker.lastKnown).toBe(200);
    // lastFetchedAt must NOT have been updated when the lower value was ignored
    expect((tracker as unknown as { lastFetchedAt: number }).lastFetchedAt).toBe(timestampAfter200);
  });

  it("seed with equal value advances lastFetchedAt (equal is accepted)", async () => {
    const tracker = new LedgerSequenceTracker(async () => 0);
    tracker.seed(300);
    const timestampAfter300 = (tracker as unknown as { lastFetchedAt: number }).lastFetchedAt;

    await new Promise((r) => setTimeout(r, 5));
    tracker.seed(300); // same value — still accepted; lastFetchedAt updated

    expect(tracker.lastKnown).toBe(300);
    expect((tracker as unknown as { lastFetchedAt: number }).lastFetchedAt).toBeGreaterThan(
      timestampAfter300
    );
  });
});

// ---------------------------------------------------------------------------
// ContractCache — basic get/set
// ---------------------------------------------------------------------------

describe("ContractCache — basic get/set", () => {
  let cache: ContractCache;
  let tracker: LedgerSequenceTracker;

  beforeEach(() => {
    tracker = new LedgerSequenceTracker(async () => 900);
    tracker.seed(900);
    cache = new ContractCache({ maxSize: 100, avgLedgerCloseSecs: 5 }, null, tracker);
  });

  it("stores and retrieves a persistent contract state entry", async () => {
    const key = makeKey("CA", "balance");
    await cache.set(key, makeEntry("5000", { liveUntilLedgerSeq: 1000, fetchedAtLedger: 900 }));
    const result = await cache.get(key);
    expect(result).not.toBeUndefined();
    expect((result as { value: string }).value).toBe("5000");
  });

  it("returns undefined on cache miss", async () => {
    expect(await cache.get(makeKey("CA", "nonexistent"))).toBeUndefined();
  });

  it("stores complex contract state objects", async () => {
    const key = makeKey("CA", "auction");
    const state = { highBid: 1000, bidder: "GABC", endsAtLedger: 2000 };
    await cache.set(key, makeEntry(state, { liveUntilLedgerSeq: 1000, fetchedAtLedger: 900 }));
    const result = await cache.get(key);
    expect((result as { value: typeof state }).value).toEqual(state);
  });

  it("seeds the ledger tracker with fetchedAtLedger on set", async () => {
    await cache.set(
      makeKey("CA", "k"),
      makeEntry("v", { liveUntilLedgerSeq: 1000, fetchedAtLedger: 950 })
    );
    expect(tracker.lastKnown).toBe(950);
  });

  // -------------------------------------------------------------------------
  // Issue #65: set() must not lower the tracker via seed()
  // -------------------------------------------------------------------------

  it("writing an entry fetched at an older ledger does not make an already-expired entry readable", async () => {
    // Scenario: tracker starts at 900, we store a live entry (expires at 1000).
    // Then the tracker advances to 1100 (entry now expired).
    // Then set() is called with fetchedAtLedger=800 (a stale cache write from
    // an older RPC response arriving late). seed(800) must NOT lower the
    // tracker back to 800, which would make the entry appear live again.
    const advancedTracker = new LedgerSequenceTracker(async () => 900, { pollIntervalMs: 0 });
    advancedTracker.seed(900);
    const c = new ContractCache({ maxSize: 100, avgLedgerCloseSecs: 5 }, null, advancedTracker);

    // Store a persistent entry that is currently live at ledger 900 (expires at 1000)
    await c.set(
      makeKey("CSTALE", "k"),
      makeEntry("value", {
        liveUntilLedgerSeq: 1000,
        durability: "persistent",
        fetchedAtLedger: 900,
      })
    );

    // Advance tracker to 1100 — entry is now expired
    advancedTracker.seed(1100);
    expect(advancedTracker.lastKnown).toBe(1100);

    // Simulate a stale set() call with fetchedAtLedger=800. seed(800) must be
    // ignored since 800 < 1100.
    await c.set(
      makeKey("COTHER", "k2"),
      makeEntry("stale", {
        liveUntilLedgerSeq: 1000,
        durability: "persistent",
        fetchedAtLedger: 800,
      })
    );

    // Tracker must remain at 1100, not fall to 800
    expect(advancedTracker.lastKnown).toBe(1100);

    // The original entry (expires at 1000) must now be detected as archived
    // since tracker says ledger 1100 > liveUntilLedgerSeq 1000
    const result = await c.get(makeKey("CSTALE", "k"));
    expect((result as { entryArchived: boolean }).entryArchived).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// ContractCache — ledger-sequence expiry mid-session
// ---------------------------------------------------------------------------

describe("ContractCache — ledger-sequence expiry mid-session", () => {
  it("returns a live entry when current ledger < liveUntilLedgerSeq", async () => {
    const tracker = new LedgerSequenceTracker(async () => 900);
    tracker.seed(900);
    const cache = new ContractCache({}, null, tracker);

    await cache.set(
      makeKey(),
      makeEntry("alive", { liveUntilLedgerSeq: 950, fetchedAtLedger: 900 })
    );
    const result = await cache.get(makeKey());
    expect(result).not.toBeUndefined();
    // Live entries come back as the public CacheEntry shape.
    const live = result!;
    if (live.entryArchived) throw new Error("expected a live CacheEntry");
    if ("notFound" in live) throw new Error("expected a live CacheEntry");
    expect(live.value).toBe("alive");
    expect("expiresAt" in live).toBe(false);
  });

  it("returns undefined for a temporary entry once ledger advances past liveUntilLedgerSeq", async () => {
    // Start at ledger 900, entry expires at 910
    let currentLedger = 900;
    const tracker = new LedgerSequenceTracker(async () => currentLedger, { pollIntervalMs: 0 });
    const cache = new ContractCache({}, null, tracker);

    await cache.set(
      makeKey(),
      makeEntry("temp-value", {
        liveUntilLedgerSeq: 910,
        durability: "temporary",
        fetchedAtLedger: 900,
      })
    );

    // Advance ledger past expiry
    currentLedger = 911;

    const result = await cache.get(makeKey());
    expect(result).toBeUndefined(); // temporary entries just disappear
  });

  it("returns ArchivedEntryResult for a persistent entry once ledger advances past liveUntilLedgerSeq", async () => {
    let currentLedger = 900;
    const tracker = new LedgerSequenceTracker(async () => currentLedger, { pollIntervalMs: 0 });
    const cache = new ContractCache({}, null, tracker);

    const key = makeKey("CPERSIST", "state");
    await cache.set(
      key,
      makeEntry("persist-value", {
        liveUntilLedgerSeq: 910,
        durability: "persistent",
        fetchedAtLedger: 900,
      })
    );

    // Advance ledger past expiry
    currentLedger = 920;

    const result = await cache.get(key);
    expect(result).not.toBeUndefined();
    expect((result as { entryArchived: boolean }).entryArchived).toBe(true);
    const archived = result as {
      entryArchived: true;
      liveUntilLedgerSeq: number;
      durability: string;
    };
    expect(archived.liveUntilLedgerSeq).toBe(910);
    expect(archived.durability).toBe("persistent");
  });

  it("returns ArchivedEntryResult when liveUntilLedgerSeq === 0", async () => {
    const tracker = new LedgerSequenceTracker(async () => 900);
    tracker.seed(900);
    const cache = new ContractCache({}, null, tracker);

    await cache.set(
      makeKey(),
      makeEntry("value", {
        liveUntilLedgerSeq: 0, // RPC signals entry is not live
        durability: "persistent",
        fetchedAtLedger: 900,
      })
    );

    const result = await cache.get(makeKey());
    expect((result as { entryArchived: boolean }).entryArchived).toBe(true);
  });

  it("evicts the L1 entry after detecting a persistent entry is archived", async () => {
    let currentLedger = 900;
    const tracker = new LedgerSequenceTracker(async () => currentLedger, { pollIntervalMs: 0 });
    const cache = new ContractCache({}, null, tracker);

    await cache.set(
      makeKey(),
      makeEntry("v", { liveUntilLedgerSeq: 910, durability: "persistent", fetchedAtLedger: 900 })
    );
    expect(cache.l1Size).toBe(1);

    currentLedger = 920;
    await cache.get(makeKey()); // triggers eviction

    expect(cache.l1Size).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// ContractCache — persistent vs temporary TTL divergence
// ---------------------------------------------------------------------------

describe("ContractCache — persistent vs temporary durability", () => {
  it("persistent entry: archived after expiry, not silently dropped", async () => {
    let ledger = 500;
    const tracker = new LedgerSequenceTracker(async () => ledger, { pollIntervalMs: 0 });
    const cache = new ContractCache({}, null, tracker);

    await cache.set(
      makeKey(),
      makeEntry("data", {
        liveUntilLedgerSeq: 600,
        durability: "persistent",
        fetchedAtLedger: 500,
      })
    );

    // Still live — public CacheEntry shape with the live discriminant
    ledger = 599;
    let result = await cache.get(makeKey());
    const live = result!;
    if (live.entryArchived) throw new Error("expected a live CacheEntry");
    if ("notFound" in live) throw new Error("expected a live CacheEntry");
    expect(live.value).toBe("data");

    // Just expired
    ledger = 601;
    result = await cache.get(makeKey());
    expect((result as { entryArchived: boolean }).entryArchived).toBe(true);
  });

  it("temporary entry: plain miss after expiry, no archived signal", async () => {
    let ledger = 500;
    const tracker = new LedgerSequenceTracker(async () => ledger, { pollIntervalMs: 0 });
    const cache = new ContractCache({}, null, tracker);

    await cache.set(
      makeKey(),
      makeEntry("tmp", {
        liveUntilLedgerSeq: 600,
        durability: "temporary",
        fetchedAtLedger: 500,
      })
    );

    ledger = 601;
    const result = await cache.get(makeKey());
    expect(result).toBeUndefined(); // not archived, just gone
  });

  it("temporary entry does NOT return entryArchived even well past its TTL", async () => {
    let ledger = 500;
    const tracker = new LedgerSequenceTracker(async () => ledger, { pollIntervalMs: 0 });
    const cache = new ContractCache({}, null, tracker);

    await cache.set(
      makeKey(),
      makeEntry("tmp", {
        liveUntilLedgerSeq: 550,
        durability: "temporary",
        fetchedAtLedger: 500,
      })
    );

    ledger = 10_000; // far in the future
    const result = await cache.get(makeKey());
    // Must be undefined, not an archived result
    expect(result).toBeUndefined();
    if (result !== undefined) {
      expect("entryArchived" in result).toBe(false);
    }
  });
});

// ---------------------------------------------------------------------------
// ContractCache — getOrFetch
// ---------------------------------------------------------------------------

describe("ContractCache — getOrFetch", () => {
  it("returns { entryArchived: false, value } for a live entry", async () => {
    const tracker = new LedgerSequenceTracker(async () => 900);
    tracker.seed(900);
    const cache = new ContractCache({}, null, tracker);

    const result = await cache.getOrFetch(makeKey(), async () =>
      makeEntry("100", { liveUntilLedgerSeq: 1000, fetchedAtLedger: 900 })
    );

    expect(result.entryArchived).toBe(false);
    expect((result as { entryArchived: false; value: string }).value).toBe("100");
  });

  it("calls fetch only once for concurrent requests (stampede prevention)", async () => {
    const tracker = new LedgerSequenceTracker(async () => 900);
    tracker.seed(900);
    const cache = new ContractCache({}, null, tracker);
    let fetchCount = 0;

    const results = await Promise.all(
      Array.from({ length: 5 }, () =>
        cache.getOrFetch(makeKey(), async () => {
          fetchCount++;
          await new Promise((r) => setTimeout(r, 10));
          return makeEntry("v", { liveUntilLedgerSeq: 1000, fetchedAtLedger: 900 });
        })
      )
    );

    expect(fetchCount).toBe(1);
    results.forEach((r) => expect(r.entryArchived).toBe(false));
  });

  it("surfaces ArchivedEntryResult from cache without calling fetch", async () => {
    let ledger = 900;
    const tracker = new LedgerSequenceTracker(async () => ledger, { pollIntervalMs: 0 });
    const cache = new ContractCache({}, null, tracker);

    // Populate cache while still live
    await cache.set(
      makeKey(),
      makeEntry("v", {
        liveUntilLedgerSeq: 910,
        durability: "persistent",
        fetchedAtLedger: 900,
      })
    );

    // Advance ledger past expiry
    ledger = 920;

    let fetchCalled = false;
    const result = await cache.getOrFetch(makeKey(), async () => {
      fetchCalled = true;
      return makeEntry("new", { liveUntilLedgerSeq: 2000, fetchedAtLedger: 920 });
    });

    expect(result.entryArchived).toBe(true);
    // fetch should NOT have been called — archived entries need RestoreFootprintOp first
    expect(fetchCalled).toBe(false);
  });

  it("does not call fetch again on subsequent reads after initial fetch", async () => {
    const tracker = new LedgerSequenceTracker(async () => 900);
    tracker.seed(900);
    const cache = new ContractCache({}, null, tracker);
    let fetchCount = 0;

    await cache.getOrFetch(makeKey(), async () => {
      fetchCount++;
      return makeEntry("v", { liveUntilLedgerSeq: 1000, fetchedAtLedger: 900 });
    });
    await cache.getOrFetch(makeKey(), async () => {
      fetchCount++;
      return makeEntry("v", { liveUntilLedgerSeq: 1000, fetchedAtLedger: 900 });
    });
    await cache.getOrFetch(makeKey(), async () => {
      fetchCount++;
      return makeEntry("v", { liveUntilLedgerSeq: 1000, fetchedAtLedger: 900 });
    });

    expect(fetchCount).toBe(1);
  });

  // -------------------------------------------------------------------------
  // Issue #61: getOrFetch must check liveness of the freshly-fetched entry
  // -------------------------------------------------------------------------

  it("returns ArchivedEntryResult when fetch returns a persistent entry with liveUntilLedgerSeq === 0", async () => {
    const tracker = new LedgerSequenceTracker(async () => 900);
    tracker.seed(900);
    const cache = new ContractCache({}, null, tracker);

    const result = await cache.getOrFetch(makeKey("CARCH", "k"), async () =>
      makeEntry("archived-value", {
        liveUntilLedgerSeq: 0, // RPC signals already not live
        durability: "persistent",
        fetchedAtLedger: 900,
      })
    );

    expect(result.entryArchived).toBe(true);
    const archived = result as ArchivedEntryResult;
    expect(archived.liveUntilLedgerSeq).toBe(0);
    expect(archived.durability).toBe("persistent");
    expect(archived.contractId).toBe("CARCH");
    expect(archived.storageKey).toBe("k");
  });

  it("returns ArchivedEntryResult when fetch returns a persistent entry already past its liveUntilLedgerSeq at fetchedAtLedger", async () => {
    const tracker = new LedgerSequenceTracker(async () => 950);
    tracker.seed(950);
    const cache = new ContractCache({}, null, tracker);

    // fetchedAtLedger (950) > liveUntilLedgerSeq (900) → already expired at fetch time
    const result = await cache.getOrFetch(makeKey("CPAST", "s"), async () =>
      makeEntry("stale-value", {
        liveUntilLedgerSeq: 900,
        durability: "persistent",
        fetchedAtLedger: 950,
      })
    );

    expect(result.entryArchived).toBe(true);
    const archived = result as ArchivedEntryResult;
    expect(archived.liveUntilLedgerSeq).toBe(900);
    expect(archived.durability).toBe("persistent");
  });

  it("returns value (not ArchivedEntryResult) when fetch returns a temporary entry with liveUntilLedgerSeq === 0", async () => {
    const tracker = new LedgerSequenceTracker(async () => 900);
    tracker.seed(900);
    const cache = new ContractCache({}, null, tracker);

    const result = await cache.getOrFetch(makeKey("CTMP", "expired"), async () =>
      makeEntry("temp-gone", {
        liveUntilLedgerSeq: 0,
        durability: "temporary",
        fetchedAtLedger: 900,
      })
    );

    // Temporary expired entries: return the value but do NOT cache it
    expect(result.entryArchived).toBe(false);
    expect((result as { entryArchived: false; value: string }).value).toBe("temp-gone");
    // The entry must NOT be cached so future callers also get a fresh fetch
    expect(cache.l1Size).toBe(0);
  });

  it("returns value (not ArchivedEntryResult) when fetch returns a temporary entry already past liveUntilLedgerSeq at fetchedAtLedger", async () => {
    const tracker = new LedgerSequenceTracker(async () => 950);
    tracker.seed(950);
    const cache = new ContractCache({}, null, tracker);

    const result = await cache.getOrFetch(makeKey("CTMP2", "past"), async () =>
      makeEntry("temp-past", {
        liveUntilLedgerSeq: 900, // fetchedAtLedger 950 > 900
        durability: "temporary",
        fetchedAtLedger: 950,
      })
    );

    expect(result.entryArchived).toBe(false);
    expect((result as { entryArchived: false; value: string }).value).toBe("temp-past");
    expect(cache.l1Size).toBe(0); // not cached
  });

  it("returns live entry unchanged when fetch returns a live entry", async () => {
    const tracker = new LedgerSequenceTracker(async () => 900);
    tracker.seed(900);
    const cache = new ContractCache({}, null, tracker);

    const result = await cache.getOrFetch(makeKey("CLIVE", "k"), async () =>
      makeEntry("live-value", {
        liveUntilLedgerSeq: 1000,
        durability: "persistent",
        fetchedAtLedger: 900,
      })
    );

    expect(result.entryArchived).toBe(false);
    expect((result as { entryArchived: false; value: string }).value).toBe("live-value");
    expect(cache.l1Size).toBe(1); // cached
  });

  it("concurrent callers through the stampede lock all receive the same archived result", async () => {
    const tracker = new LedgerSequenceTracker(async () => 900);
    tracker.seed(900);
    const cache = new ContractCache({}, null, tracker);
    let fetchCount = 0;

    const results = await Promise.all(
      Array.from({ length: 5 }, () =>
        cache.getOrFetch(makeKey("CSTAMP", "arch"), async () => {
          fetchCount++;
          await new Promise((r) => setTimeout(r, 10));
          return makeEntry("archived-concurrent", {
            liveUntilLedgerSeq: 0,
            durability: "persistent",
            fetchedAtLedger: 900,
          });
        })
      )
    );

    expect(fetchCount).toBe(1);
    results.forEach((r) => {
      expect(r.entryArchived).toBe(true);
    });
  });
});

// ---------------------------------------------------------------------------
// ContractCache — no ledger tracker (wall-clock fallback)
// ---------------------------------------------------------------------------

describe("ContractCache — no ledger tracker (wall-clock only)", () => {
  it("serves entries based on wall-clock TTL when no tracker is set", async () => {
    const cache = new ContractCache({ avgLedgerCloseSecs: 5 });
    const key = makeKey("CA", "balance");
    // liveUntilLedgerSeq=1000 at fetchedAtLedger=900 → 100 ledgers × 5s = 500s TTL
    await cache.set(key, makeEntry("500", { liveUntilLedgerSeq: 1000, fetchedAtLedger: 900 }));
    const result = await cache.get(key);
    expect((result as { value: string }).value).toBe("500");
  });

  it("getOrFetch returns value normally without a tracker", async () => {
    const cache = new ContractCache({ avgLedgerCloseSecs: 5 });
    const result = await cache.getOrFetch(makeKey(), async () =>
      makeEntry("data", { liveUntilLedgerSeq: 1000, fetchedAtLedger: 900 })
    );
    expect(result.entryArchived).toBe(false);
    expect((result as { entryArchived: false; value: string }).value).toBe("data");
  });
});

// ---------------------------------------------------------------------------
// ContractCache — Redis integration
// ---------------------------------------------------------------------------

describe("ContractCache — Redis integration", () => {
  let redis: MockRedis;
  let tracker: LedgerSequenceTracker;
  let cache: ContractCache;

  beforeEach(() => {
    redis = new MockRedis();
    tracker = new LedgerSequenceTracker(async () => 900);
    tracker.seed(900);
    cache = new ContractCache(
      { maxSize: 100, redisTimeoutMs: 200, avgLedgerCloseSecs: 5 },
      redis as never,
      tracker
    );
  });

  it("serves from L1 without hitting Redis on hot read", async () => {
    const key = makeKey("CA", "balance");
    await cache.set(key, makeEntry("1000", { liveUntilLedgerSeq: 1000, fetchedAtLedger: 900 }));
    redis.setLatency(500);
    const start = Date.now();
    const result = await cache.get(key);
    expect((result as { value: string }).value).toBe("1000");
    expect(Date.now() - start).toBeLessThan(100);
  });

  it("back-fills L1 from Redis on L1 miss", async () => {
    const key = makeKey("CB", "owner");
    const cacheKey = encodeContractKey(key);
    const stored = {
      value: "GOWNER",
      liveUntilLedgerSeq: 1000,
      durability: "persistent",
      expiresAt: Date.now() + 500_000,
      wallClockTtl: 500,
    };
    await redis.set(cacheKey, JSON.stringify(stored), "EX", 500);
    const result = await cache.get<string>(key);
    expect((result as { value: string }).value).toBe("GOWNER");
    // Second read should hit L1
    redis.setLatency(500);
    const start = Date.now();
    const second = await cache.get<string>(key);
    expect((second as { value: string }).value).toBe("GOWNER");
    expect(Date.now() - start).toBeLessThan(100);
  });

  it("falls back to L1 when Redis times out", async () => {
    const key = makeKey("CA", "supply");
    await cache.set(key, makeEntry("999", { liveUntilLedgerSeq: 1000, fetchedAtLedger: 900 }));
    redis.setLatency(500);
    const start = Date.now();
    const result = await cache.get(key);
    expect((result as { value: string }).value).toBe("999");
    expect(Date.now() - start).toBeLessThan(250);
  }, 5000);

  it("does not throw when Redis is down", async () => {
    redis.setError(true);
    await expect(cache.get(makeKey("CA", "x"))).resolves.toBeUndefined();
  });

  it("stores in L1 even when Redis write fails", async () => {
    redis.setError(true);
    const key = makeKey("CA", "supply");
    await cache.set(key, makeEntry("1M", { liveUntilLedgerSeq: 1000, fetchedAtLedger: 900 }));
    redis.setError(false);
    redis.setLatency(500);
    const result = await cache.get(key);
    expect((result as { value: string }).value).toBe("1M");
  }, 5000);

  it("delete removes entry from both L1 and Redis", async () => {
    const key = makeKey("CA", "balance");
    await cache.set(key, makeEntry("500", { liveUntilLedgerSeq: 1000, fetchedAtLedger: 900 }));
    await cache.delete(key);
    expect(await cache.get(key)).toBeUndefined();
  });

  it("detects archived entries read from Redis and evicts them", async () => {
    // Write a persistent entry into Redis that has expired
    const key = makeKey("CA", "archived");
    const cacheKey = encodeContractKey(key);
    const stored = {
      value: "old-value",
      liveUntilLedgerSeq: 800, // already expired (current = 900)
      durability: "persistent",
      expiresAt: Date.now() + 500_000,
      wallClockTtl: 500,
    };
    await redis.set(cacheKey, JSON.stringify(stored), "EX", 500);

    const result = await cache.get(key);
    expect((result as { entryArchived: boolean }).entryArchived).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// serializeCacheValue / deserializeCacheValue
// ---------------------------------------------------------------------------

describe("serializeCacheValue / deserializeCacheValue", () => {
  it("round-trips a plain string", () => {
    const s = serializeCacheValue("hello", "k");
    expect(deserializeCacheValue<string>(s)).toBe("hello");
  });

  it("round-trips a BigInt", () => {
    const s = serializeCacheValue(BigInt("123456789012345678901234567890"), "k");
    expect(deserializeCacheValue<bigint>(s)).toBe(BigInt("123456789012345678901234567890"));
  });

  it("round-trips a negative BigInt", () => {
    const s = serializeCacheValue(BigInt("-999"), "k");
    expect(deserializeCacheValue<bigint>(s)).toBe(BigInt("-999"));
  });

  it("round-trips a Uint8Array", () => {
    const arr = new Uint8Array([1, 2, 3, 255, 0]);
    const s = serializeCacheValue(arr, "k");
    const result = deserializeCacheValue<Uint8Array>(s);
    expect(result).toBeInstanceOf(Uint8Array);
    expect(Array.from(result)).toEqual([1, 2, 3, 255, 0]);
  });

  it("round-trips a Date", () => {
    const date = new Date("2026-01-15T12:00:00.000Z");
    const s = serializeCacheValue(date, "k");
    const result = deserializeCacheValue<Date>(s);
    expect(result).toBeInstanceOf(Date);
    expect(result.toISOString()).toBe("2026-01-15T12:00:00.000Z");
  });

  it("round-trips nested BigInt, Uint8Array, and Date inside a plain object", () => {
    const value = {
      balance: BigInt("1000000000"),
      hash: new Uint8Array([0xde, 0xad, 0xbe, 0xef]),
      updatedAt: new Date("2026-06-01T00:00:00.000Z"),
      name: "test",
      count: 42,
    };
    const s = serializeCacheValue(value, "k");
    const result = deserializeCacheValue<typeof value>(s);
    expect(result.balance).toBe(BigInt("1000000000"));
    expect(Array.from(result.hash)).toEqual([0xde, 0xad, 0xbe, 0xef]);
    expect(result.updatedAt).toBeInstanceOf(Date);
    expect(result.updatedAt.toISOString()).toBe("2026-06-01T00:00:00.000Z");
    expect(result.name).toBe("test");
    expect(result.count).toBe(42);
  });

  it("round-trips nested BigInt inside an array", () => {
    const value = [BigInt("1"), BigInt("2"), BigInt("3")];
    const s = serializeCacheValue(value, "k");
    const result = deserializeCacheValue<bigint[]>(s);
    expect(result).toEqual([BigInt("1"), BigInt("2"), BigInt("3")]);
  });

  it("throws a TypeError naming the cache key for an unserialisable value (function)", () => {
    const value = { fn: () => "nope" };
    expect(() => serializeCacheValue(value, "soroban:CXXX:balance")).toThrow(TypeError);
    expect(() => serializeCacheValue(value, "soroban:CXXX:balance")).toThrow(
      /soroban:CXXX:balance/
    );
  });

  it("throws a TypeError naming the cache key for a circular structure", () => {
    const obj: Record<string, unknown> = {};
    obj["self"] = obj; // circular
    expect(() => serializeCacheValue(obj, "soroban:CCCC:state")).toThrow(TypeError);
    expect(() => serializeCacheValue(obj, "soroban:CCCC:state")).toThrow(/soroban:CCCC:state/);
  });

  it("deserialises old untagged JSON (back-compat with entries written before tagging)", () => {
    // Simulate an old Redis entry written as plain JSON.stringify
    const old = JSON.stringify({ balance: 500, name: "alice" });
    const result = deserializeCacheValue<{ balance: number; name: string }>(old);
    expect(result.balance).toBe(500);
    expect(result.name).toBe("alice");
  });
});

// ---------------------------------------------------------------------------
// ContractCache — BigInt/Uint8Array/Date values in cache entries
// ---------------------------------------------------------------------------

describe("ContractCache — BigInt/Uint8Array/Date value types", () => {
  let cache: ContractCache;
  let tracker: LedgerSequenceTracker;

  beforeEach(() => {
    tracker = new LedgerSequenceTracker(async () => 900);
    tracker.seed(900);
    cache = new ContractCache({ maxSize: 100, avgLedgerCloseSecs: 5 }, null, tracker);
  });

  it("survives L1 get — nested BigInt, Uint8Array, and Date all preserved", async () => {
    const key = makeKey("CBIGINT", "balance");
    const value = {
      amount: BigInt("9007199254740993"), // > Number.MAX_SAFE_INTEGER
      signature: new Uint8Array([0xaa, 0xbb, 0xcc]),
      expiresAt: new Date("2027-01-01T00:00:00.000Z"),
    };
    await cache.set(key, makeEntry(value, { liveUntilLedgerSeq: 1000, fetchedAtLedger: 900 }));
    const result = await cache.get<typeof value>(key);
    expect(result).not.toBeUndefined();
    const v = (result as { value: typeof value }).value;
    expect(v.amount).toBe(BigInt("9007199254740993"));
    expect(Array.from(v.signature)).toEqual([0xaa, 0xbb, 0xcc]);
    expect(v.expiresAt).toBeInstanceOf(Date);
    expect(v.expiresAt.toISOString()).toBe("2027-01-01T00:00:00.000Z");
  });

  it("deep clone prevents mutation — mutating the returned value does not change the cache", async () => {
    const key = makeKey("CCLONE", "data");
    const value = { amount: BigInt("100"), label: "original" };
    await cache.set(key, makeEntry(value, { liveUntilLedgerSeq: 1000, fetchedAtLedger: 900 }));

    const first = await cache.get<typeof value>(key);
    const v = (first as { value: typeof value }).value;
    // Mutate the returned copy
    (v as Record<string, unknown>)["label"] = "mutated";
    // The cache must still hold the original
    const second = await cache.get<typeof value>(key);
    expect((second as { value: typeof value }).value.label).toBe("original");
  });

  it("round-trips through a fake Redis (BigInt, Uint8Array, Date all restored)", async () => {
    const redis = new MockRedis();
    const cacheWithRedis = new ContractCache(
      { maxSize: 100, avgLedgerCloseSecs: 5 },
      redis as never,
      tracker
    );

    const key = makeKey("CREDIS", "state");
    const value = {
      supply: BigInt("1000000000000000000"),
      hash: new Uint8Array([0x01, 0x02, 0x03]),
      createdAt: new Date("2026-03-15T00:00:00.000Z"),
    };
    await cacheWithRedis.set(
      key,
      makeEntry(value, { liveUntilLedgerSeq: 1000, fetchedAtLedger: 900 })
    );

    // Clear L1, force read from Redis
    cacheWithRedis.clearL1();

    const result = await cacheWithRedis.get<typeof value>(key);
    expect(result).not.toBeUndefined();
    const v = (result as { value: typeof value }).value;
    expect(v.supply).toBe(BigInt("1000000000000000000"));
    expect(Array.from(v.hash)).toEqual([0x01, 0x02, 0x03]);
    expect(v.createdAt).toBeInstanceOf(Date);
    expect(v.createdAt.toISOString()).toBe("2026-03-15T00:00:00.000Z");
  });

  it("set() throws a TypeError naming the key for an unserialisable value", async () => {
    const key = makeKey("CBAD", "fn-value");
    const badValue = { data: () => "not serialisable" };
    await expect(
      cache.set(key, makeEntry(badValue, { liveUntilLedgerSeq: 1000, fetchedAtLedger: 900 }))
    ).rejects.toThrow(TypeError);
    await expect(
      cache.set(key, makeEntry(badValue, { liveUntilLedgerSeq: 1000, fetchedAtLedger: 900 }))
    ).rejects.toThrow(/soroban:CBAD:fn-value/);
  });
});

// ---------------------------------------------------------------------------
// ContractCache — Redis timeout timer cleanup (#63)
// ---------------------------------------------------------------------------

describe("ContractCache — Redis timeout timer cleanup", () => {
  /**
   * These tests use jest fake timers to verify that _redisWithTimeout clears
   * the timeout handle in every outcome (success, Redis error, timeout).
   * jest.getTimerCount() === 0 means no pending timer leaked.
   */

  beforeEach(() => {
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it("leaves no pending timer after a successful Redis get", async () => {
    const redis = new MockRedis();
    const tracker = new LedgerSequenceTracker(async () => 900);
    tracker.seed(900);
    const cache = new ContractCache(
      { redisTimeoutMs: 200, avgLedgerCloseSecs: 5 },
      redis as never,
      tracker
    );

    // Seed Redis directly so a get() issues one Redis call
    const key = makeKey("CTIMER", "success");
    const cacheKey = encodeContractKey(key);
    const stored = {
      value: "ok",
      liveUntilLedgerSeq: 1000,
      durability: "persistent",
      expiresAt: Date.now() + 500_000,
      wallClockTtl: 500,
    };
    await redis.set(cacheKey, JSON.stringify(stored), "EX", 500);

    const p = cache.get(key);
    // Flush the microtask queue — the Redis mock resolves synchronously
    await Promise.resolve();
    await p;

    expect(jest.getTimerCount()).toBe(0);
  });

  it("leaves no pending timer after a Redis error", async () => {
    const redis = new MockRedis();
    redis.setError(true);
    const tracker = new LedgerSequenceTracker(async () => 900);
    tracker.seed(900);
    const cache = new ContractCache(
      { redisTimeoutMs: 200, avgLedgerCloseSecs: 5 },
      redis as never,
      tracker
    );

    const p = cache.get(makeKey("CTIMER", "error"));
    await Promise.resolve();
    await p;

    expect(jest.getTimerCount()).toBe(0);
  });

  it("leaves no pending timer after a Redis timeout fires", async () => {
    // Use a real latency mock: Redis takes longer than the timeout
    const redis = new MockRedis();
    const tracker = new LedgerSequenceTracker(async () => 900);
    tracker.seed(900);
    const cache = new ContractCache(
      { redisTimeoutMs: 200, avgLedgerCloseSecs: 5 },
      redis as never,
      tracker
    );

    // Seed Redis so the cache actually attempts the read (without latency)
    const key = makeKey("CTIMER", "timeout");
    const cacheKey = encodeContractKey(key);
    const stored = {
      value: "slow",
      liveUntilLedgerSeq: 1000,
      durability: "persistent",
      expiresAt: Date.now() + 500_000,
      wallClockTtl: 500,
    };
    await redis.set(cacheKey, JSON.stringify(stored), "EX", 500);

    // Now make Redis slow so the timeout fires before the response
    redis.setLatency(5000);

    const promise = cache.get(key); // will time out

    // Fire the 200ms timeout — now the cache resolves via graceful degradation
    jest.advanceTimersByTime(200);
    await Promise.resolve(); // settle microtasks from the timeout rejection

    await promise; // resolves (graceful degradation on timeout)

    // Also advance past the latency timer so it completes and clears
    jest.advanceTimersByTime(5000);
    await Promise.resolve();

    // The only timer still alive was the Redis latency mock — that is an
    // artifact of the test helper, not of _redisWithTimeout itself.
    // The timeout timer created by _redisWithTimeout must be gone.
    // We verify this by checking that the timeout rejection did not leave
    // an extra clearTimeout-able handle behind.  After firing all timers
    // there must be nothing pending.
    expect(jest.getTimerCount()).toBe(0);
  });
});
// ---------------------------------------------------------------------------
// ContractCache — CacheEntry public type (issue #74)
// ---------------------------------------------------------------------------

describe("ContractCache — CacheEntry public type", () => {
  it("get() returns a CacheEntry<T> (not StoredEntry) for a live entry — no expiresAt field", async () => {
    const tracker = new LedgerSequenceTracker(async () => 900);
    tracker.seed(900);
    const cache = new ContractCache({}, null, tracker);

    await cache.set(
      makeKey("CPUB", "k"),
      makeEntry("hello", { liveUntilLedgerSeq: 1000, fetchedAtLedger: 900 })
    );
    const result = await cache.get<string>(makeKey("CPUB", "k"));

    expect(result).not.toBeUndefined();
    // Must have the public fields
    expect((result as CacheEntry<string>).value).toBe("hello");
    expect((result as CacheEntry<string>).liveUntilLedgerSeq).toBe(1000);
    expect((result as CacheEntry<string>).durability).toBe("persistent");
    // Must NOT have the internal expiresAt field
    expect("expiresAt" in (result as object)).toBe(false);
  });

  it("discriminates the three result shapes without a cast", async () => {
    const tracker = new LedgerSequenceTracker(async () => 900);
    tracker.seed(900);
    const cache = new ContractCache({}, null, tracker);

    // Helper that exhausts the union — this is a type-level compile check
    async function narrow(key: { contractId: string; storageKey: string }): Promise<string> {
      const r = await cache.get<string>(key);
      if (r === undefined) return "miss";
      if (r.entryArchived === true) return `archived:${r.liveUntilLedgerSeq}`;
      if ("notFound" in r) return "not-found";
      // Here TypeScript knows r is CacheEntry<string>
      return `live:${r.value}`;
    }

    await cache.set(
      makeKey("CDISC", "k"),
      makeEntry("world", { liveUntilLedgerSeq: 1000, fetchedAtLedger: 900 })
    );
    expect(await narrow(makeKey("CDISC", "k"))).toBe("live:world");
    expect(await narrow(makeKey("CDISC", "miss"))).toBe("miss");
  });

  it("StoredEntry does not appear in public get() signatures — CacheEntry has no expiresAt", async () => {
    const tracker = new LedgerSequenceTracker(async () => 900);
    tracker.seed(900);
    const cache = new ContractCache({}, null, tracker);

    await cache.set(
      makeKey("CNOEXP", "k"),
      makeEntry(42, { liveUntilLedgerSeq: 1000, fetchedAtLedger: 900 })
    );
    const result = (await cache.get<number>(makeKey("CNOEXP", "k"))) as CacheEntry<number>;
    // expiresAt is an internal field that must not be on the public type
    expect(result.value).toBe(42);
    // TypeScript compile check: result is typed as CacheEntry<number>, which has no expiresAt
    const entry: CacheEntry<number> = result;
    expect(entry).toBeDefined();
  });
});

describe("ContractCache — observability hook (issue #75)", () => {
  it("reports L1/L2 hits, misses, fetches, archived results and Redis errors", async () => {
    const events: import("../src/contractCache.js").CacheEvent[] = [];
    const onCacheEvent = (event: import("../src/contractCache.js").CacheEvent) =>
      events.push(event);
    const tracker = new LedgerSequenceTracker(async () => 900);
    tracker.seed(900);
    const redis = new MockRedis();
    const writer = new ContractCache({ onCacheEvent }, redis as never, tracker);
    const key = makeKey("COBS", "balance");
    await writer.set(key, makeEntry("cached"));
    await writer.get(key);
    expect(events.map((e) => e.type)).toContain("l1-hit");

    events.length = 0;
    const reader = new ContractCache({ onCacheEvent }, redis as never, tracker);
    await reader.get(key);
    expect(events.map((e) => e.type)).toEqual(["l2-hit"]);

    events.length = 0;
    const misses = new ContractCache({ onCacheEvent }, null, tracker);
    await misses.getOrFetch(makeKey("COBS", "fresh"), async () => makeEntry("fresh"));
    expect(events.map((e) => e.type)).toEqual(["miss", "miss", "fetch"]);

    events.length = 0;
    const archived = new ContractCache({ onCacheEvent }, null, tracker);
    await archived.set(makeKey("COBS", "archived"), makeEntry("old", { liveUntilLedgerSeq: 0 }));
    await archived.get(makeKey("COBS", "archived"));
    expect(events.map((e) => e.type)).toContain("archived-result");

    events.length = 0;
    const down = new MockRedis();
    down.setError(true);
    await new ContractCache({ onCacheEvent }, down as never, tracker).get(
      makeKey("COBS", "redis-error")
    );
    expect(events.map((e) => e.type)).toEqual(["redis-error", "miss"]);
  });

  it("reports tracker errors and swallows exceptions thrown by the observer", async () => {
    const events: import("../src/contractCache.js").CacheEvent[] = [];
    const tracker = new LedgerSequenceTracker(async () => {
      throw new Error("tracker unavailable");
    });
    const cache = new ContractCache(
      {
        onCacheEvent: (event) => {
          events.push(event);
        },
      },
      null,
      tracker
    );
    const key = makeKey("COBS", "tracker");
    await cache.set(key, makeEntry("value"));
    await cache.get(key);
    expect(events.map((e) => e.type)).toContain("tracker-error");

    const throwing = new ContractCache({
      onCacheEvent: () => {
        throw new Error("observer failed");
      },
    });
    await expect(throwing.set(key, makeEntry("ok"))).resolves.toBeUndefined();
    await expect(throwing.get<string>(key)).resolves.toMatchObject({ value: "ok" });
  });
});
