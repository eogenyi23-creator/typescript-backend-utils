/**
 * Tests for the Stellar Horizon event handler.
 *
 * Includes deterministic replay-window boundary coverage via the injectable
 * `now` config option (no jest fake timers are used for those cases).
 */

import {
  createHorizonEventHandler,
  computeHorizonSignature,
  verifyHorizonSignature,
  validateHorizonPayload,
  HorizonIdempotencyStore,
  RedisIdempotencyStore,
  HorizonEventHandler,
  HorizonEventQueue,
  HorizonEventPayload,
  HorizonEventRequest,
  HorizonEventResponse,
} from "../src/horizonEventHandler.js";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const TEST_SECRET = "stellar-test-secret-key-xyz";

function makePayload(overrides?: Partial<HorizonEventPayload>): HorizonEventPayload {
  return {
    id: `evt-${Date.now()}-${Math.random().toString(36).slice(2)}`,
    timestamp: Math.floor(Date.now() / 1000),
    type: "payment",
    ledger: 54321,
    data: { amount: "100.0000000", asset: "XLM", from: "GABC...", to: "GDEF..." },
    ...overrides,
  };
}

function makeRequest(payload: HorizonEventPayload, secret = TEST_SECRET, overrides?: Partial<HorizonEventRequest>): HorizonEventRequest {
  const rawBody = Buffer.from(JSON.stringify(payload), "utf8");
  return {
    rawBody,
    headers: { "x-stellar-signature": computeHorizonSignature(secret, rawBody) },
    ...overrides,
  };
}

class MockResponse {
  statusCode = 200;
  body: unknown = null;
  status(code: number): this { this.statusCode = code; return this; }
  json(b: unknown): void { this.body = b; }
  end(b?: string): void { this.body = b; }
}

// ---------------------------------------------------------------------------
// computeHorizonSignature
// ---------------------------------------------------------------------------

describe("computeHorizonSignature", () => {
  it("produces a 64-char hex string", () => {
    const sig = computeHorizonSignature("secret", Buffer.from("body"));
    expect(sig).toHaveLength(64);
    expect(/^[0-9a-f]+$/.test(sig)).toBe(true);
  });

  it("differs with different secrets", () => {
    const b = Buffer.from("body");
    expect(computeHorizonSignature("s1", b)).not.toBe(computeHorizonSignature("s2", b));
  });
});

// ---------------------------------------------------------------------------
// verifyHorizonSignature
// ---------------------------------------------------------------------------

describe("verifyHorizonSignature", () => {
  it("returns true for a valid Horizon signature", () => {
    const body = Buffer.from("stellar_event");
    const sig = computeHorizonSignature(TEST_SECRET, body);
    expect(verifyHorizonSignature(TEST_SECRET, body, sig)).toBe(true);
  });

  it("accepts sha256= prefix (standard format)", () => {
    const body = Buffer.from("stellar_event");
    const sig = "sha256=" + computeHorizonSignature(TEST_SECRET, body);
    expect(verifyHorizonSignature(TEST_SECRET, body, sig)).toBe(true);
  });

  it("accepts uppercase hex encoding of the correct signature", () => {
    const body = Buffer.from("stellar_event");
    const sig = computeHorizonSignature(TEST_SECRET, body).toUpperCase();
    expect(verifyHorizonSignature(TEST_SECRET, body, sig)).toBe(true);
  });

  it("accepts sha256= prefix combined with uppercase hex", () => {
    const body = Buffer.from("stellar_event");
    const sig = "sha256=" + computeHorizonSignature(TEST_SECRET, body).toUpperCase();
    expect(verifyHorizonSignature(TEST_SECRET, body, sig)).toBe(true);
  });

  it("returns false for a 63-character signature (one hex char short)", () => {
    const body = Buffer.from("stellar_event");
    const sig = computeHorizonSignature(TEST_SECRET, body).slice(0, 63);
    expect(sig).toHaveLength(63);
    expect(verifyHorizonSignature(TEST_SECRET, body, sig)).toBe(false);
  });

  it("returns false for a 65-character signature (one hex char long)", () => {
    const body = Buffer.from("stellar_event");
    const sig = computeHorizonSignature(TEST_SECRET, body) + "0";
    expect(sig).toHaveLength(65);
    expect(verifyHorizonSignature(TEST_SECRET, body, sig)).toBe(false);
  });

  it("returns false — never throws — for a 64-character non-ASCII signature", () => {
    const body = Buffer.from("stellar_event");
    // 64 characters, but each is two UTF-8 bytes: a naive string-length check
    // passes while Buffer.from(..., "utf8") lengths mismatch and
    // timingSafeEqual would throw RangeError.
    const sig = "é".repeat(64);
    expect(sig).toHaveLength(64);
    let result: boolean | undefined;
    expect(() => { result = verifyHorizonSignature(TEST_SECRET, body, sig); }).not.toThrow();
    expect(result).toBe(false);
  });

  it("returns false for a 64-character non-hex ASCII signature", () => {
    const body = Buffer.from("stellar_event");
    const sig = "z".repeat(64);
    expect(verifyHorizonSignature(TEST_SECRET, body, sig)).toBe(false);
  });

  it("returns false for a tampered body", () => {
    const body = Buffer.from("original");
    const sig = computeHorizonSignature(TEST_SECRET, body);
    expect(verifyHorizonSignature(TEST_SECRET, Buffer.from("tampered"), sig)).toBe(false);
  });

  it("returns false for empty signature", () => {
    expect(verifyHorizonSignature(TEST_SECRET, Buffer.from("body"), "")).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// validateHorizonPayload
// ---------------------------------------------------------------------------

describe("validateHorizonPayload", () => {
  it("accepts a valid payment event", () => {
    expect(validateHorizonPayload(makePayload()).valid).toBe(true);
  });

  it("accepts a contract_event type", () => {
    expect(validateHorizonPayload(makePayload({ type: "contract_event" })).valid).toBe(true);
  });

  it("rejects null", () => {
    expect(validateHorizonPayload(null).valid).toBe(false);
  });

  it("rejects missing id", () => {
    const r = validateHorizonPayload({ timestamp: 1000, type: "payment", data: {} });
    expect(r.valid).toBe(false);
    if (!r.valid) expect(r.reason).toMatch(/id/);
  });

  it("rejects missing type", () => {
    const r = validateHorizonPayload({ id: "1", timestamp: 1000, data: {} });
    expect(r.valid).toBe(false);
    if (!r.valid) expect(r.reason).toMatch(/type/);
  });
});

// ---------------------------------------------------------------------------
// HorizonIdempotencyStore
// ---------------------------------------------------------------------------

describe("HorizonIdempotencyStore", () => {
  it("reports unseen events as not present", () => {
    const store = new HorizonIdempotencyStore();
    expect(store.has("evt-1")).toBe(false);
  });

  it("marks and tracks seen events", () => {
    const store = new HorizonIdempotencyStore();
    store.mark("evt-1", 1000);
    expect(store.has("evt-1")).toBe(true);
  });

  it("purges expired events", () => {
    const store = new HorizonIdempotencyStore();
    const oldTs = Math.floor(Date.now() / 1000) - 400;
    store.mark("old", oldTs);
    store.purgeExpired(300);
    expect(store.has("old")).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// createHorizonEventHandler
// ---------------------------------------------------------------------------

describe("createHorizonEventHandler", () => {
  let idempotency: HorizonIdempotencyStore;
  let queue: HorizonEventQueue;

  beforeEach(() => {
    idempotency = new HorizonIdempotencyStore();
    queue = new HorizonEventQueue();
  });

  describe("successful acceptance", () => {
    it("returns 202 for a valid Stellar payment event", async () => {
      const handler = createHorizonEventHandler({ secret: TEST_SECRET }, idempotency, queue);
      const payload = makePayload({ type: "payment" });
      const res = new MockResponse();
      const result = await handler(makeRequest(payload), res);
      expect(res.statusCode).toBe(202);
      expect(result.accepted).toBe(true);
      expect(result.payload?.type).toBe("payment");
    });

    it("enqueues valid Horizon events for async processing", async () => {
      const handler = createHorizonEventHandler({ secret: TEST_SECRET }, idempotency, queue);
      const payload = makePayload();
      await handler(makeRequest(payload), new MockResponse());
      expect(queue.length).toBe(1);
      expect(queue.peek()[0].id).toBe(payload.id);
    });

    it("calls onEvent callback with the verified Stellar event", async () => {
      let received: HorizonEventPayload | null = null;
      const handler = createHorizonEventHandler(
        { secret: TEST_SECRET, onEvent: (p) => { received = p; } },
        idempotency, queue
      );
      const payload = makePayload();
      await handler(makeRequest(payload), new MockResponse());
      await new Promise((r) => setTimeout(r, 10));
      expect((received as HorizonEventPayload | null)?.id).toBe(payload.id);
    });
  });

  describe("signature verification", () => {
    it("returns 401 for missing signature", async () => {
      const handler = createHorizonEventHandler({ secret: TEST_SECRET }, idempotency, queue);
      const payload = makePayload();
      const req: HorizonEventRequest = { rawBody: Buffer.from(JSON.stringify(payload)), headers: {} };
      const result = await handler(req, new MockResponse());
      expect(result.reason).toBe("invalid_signature");
    });

    it("returns 401 for tampered body", async () => {
      const handler = createHorizonEventHandler({ secret: TEST_SECRET }, idempotency, queue);
      const payload = makePayload();
      const req = makeRequest(payload);
      req.rawBody = Buffer.from('{"tampered":true}');
      const result = await handler(req, new MockResponse());
      expect(result.reason).toBe("invalid_signature");
    });

    it("returns 401 — not an unhandled rejection — for a 64-character non-ASCII signature", async () => {
      const handler = createHorizonEventHandler({ secret: TEST_SECRET }, idempotency, queue);
      const payload = makePayload();
      // Same length as a hex digest, but multi-byte characters: the handler
      // must answer 401 instead of throwing RangeError from timingSafeEqual.
      const req = makeRequest(payload, TEST_SECRET, {
        headers: { "x-stellar-signature": "é".repeat(64) },
      });
      const res = new MockResponse();
      const result = await handler(req, res);
      expect(res.statusCode).toBe(401);
      expect(result.accepted).toBe(false);
      expect(result.reason).toBe("invalid_signature");
      expect(queue.length).toBe(0);
    });

    it("returns 401 for an empty-string signature header", async () => {
      const handler = createHorizonEventHandler({ secret: TEST_SECRET }, idempotency, queue);
      const payload = makePayload();
      const req = makeRequest(payload, TEST_SECRET, {
        headers: { "x-stellar-signature": "" },
      });
      const res = new MockResponse();
      const result = await handler(req, res);
      expect(res.statusCode).toBe(401);
      expect(result.reason).toBe("invalid_signature");
    });

    it("returns 401 for a 63-character hex signature", async () => {
      const handler = createHorizonEventHandler({ secret: TEST_SECRET }, idempotency, queue);
      const payload = makePayload();
      const rawBody = Buffer.from(JSON.stringify(payload), "utf8");
      const truncated = computeHorizonSignature(TEST_SECRET, rawBody).slice(0, 63);
      const req: HorizonEventRequest = {
        rawBody,
        headers: { "x-stellar-signature": truncated },
      };
      const res = new MockResponse();
      const result = await handler(req, res);
      expect(res.statusCode).toBe(401);
      expect(result.reason).toBe("invalid_signature");
    });

    it("returns 401 for a 65-character hex signature", async () => {
      const handler = createHorizonEventHandler({ secret: TEST_SECRET }, idempotency, queue);
      const payload = makePayload();
      const rawBody = Buffer.from(JSON.stringify(payload), "utf8");
      const tooLong = computeHorizonSignature(TEST_SECRET, rawBody) + "0";
      const req: HorizonEventRequest = {
        rawBody,
        headers: { "x-stellar-signature": tooLong },
      };
      const res = new MockResponse();
      const result = await handler(req, res);
      expect(res.statusCode).toBe(401);
      expect(result.reason).toBe("invalid_signature");
    });

    it("accepts an uppercase hex encoding of the correct signature", async () => {
      const handler = createHorizonEventHandler({ secret: TEST_SECRET }, idempotency, queue);
      const payload = makePayload();
      const rawBody = Buffer.from(JSON.stringify(payload), "utf8");
      const req: HorizonEventRequest = {
        rawBody,
        headers: {
          "x-stellar-signature": computeHorizonSignature(TEST_SECRET, rawBody).toUpperCase(),
        },
      };
      const res = new MockResponse();
      const result = await handler(req, res);
      expect(res.statusCode).toBe(202);
      expect(result.accepted).toBe(true);
    });

    it("accepts a sha256= prefixed signature at the handler level", async () => {
      const handler = createHorizonEventHandler({ secret: TEST_SECRET }, idempotency, queue);
      const payload = makePayload();
      const rawBody = Buffer.from(JSON.stringify(payload), "utf8");
      const req: HorizonEventRequest = {
        rawBody,
        headers: {
          "x-stellar-signature": "sha256=" + computeHorizonSignature(TEST_SECRET, rawBody),
        },
      };
      const res = new MockResponse();
      const result = await handler(req, res);
      expect(res.statusCode).toBe(202);
      expect(result.accepted).toBe(true);
    });

    it("accepts the signature header given as an array", async () => {
      const handler = createHorizonEventHandler({ secret: TEST_SECRET }, idempotency, queue);
      const payload = makePayload();
      const rawBody = Buffer.from(JSON.stringify(payload), "utf8");
      const req: HorizonEventRequest = {
        rawBody,
        headers: {
          "x-stellar-signature": [computeHorizonSignature(TEST_SECRET, rawBody)],
        },
      };
      const res = new MockResponse();
      const result = await handler(req, res);
      expect(res.statusCode).toBe(202);
      expect(result.accepted).toBe(true);
    });

    it("returns 401 when the signature header array carries a non-ASCII value", async () => {
      const handler = createHorizonEventHandler({ secret: TEST_SECRET }, idempotency, queue);
      const payload = makePayload();
      const req = makeRequest(payload, TEST_SECRET, {
        headers: { "x-stellar-signature": ["é".repeat(64)] },
      });
      const res = new MockResponse();
      const result = await handler(req, res);
      expect(res.statusCode).toBe(401);
      expect(result.reason).toBe("invalid_signature");
    });
  });

  describe("replay attack prevention", () => {
    it("rejects Stellar events older than 300s", async () => {
      const handler = createHorizonEventHandler({ secret: TEST_SECRET }, idempotency, queue);
      const payload = makePayload({ timestamp: Math.floor(Date.now() / 1000) - 400 });
      const result = await handler(makeRequest(payload), new MockResponse());
      expect(result.reason).toBe("replay_attack");
    });

    it("rejects events far in the future (clock skew protection)", async () => {
      const handler = createHorizonEventHandler({ secret: TEST_SECRET }, idempotency, queue);
      const payload = makePayload({ timestamp: Math.floor(Date.now() / 1000) + 200 });
      const result = await handler(makeRequest(payload), new MockResponse());
      expect(result.reason).toBe("future_timestamp");
    });
  });

  describe("idempotency", () => {
    it("accepts duplicate Horizon event IDs without reprocessing", async () => {
      const handler = createHorizonEventHandler({ secret: TEST_SECRET }, idempotency, queue);
      const payload = makePayload();
      await handler(makeRequest(payload), new MockResponse());
      const result = await handler(makeRequest(payload), new MockResponse());
      expect(result.reason).toBe("duplicate");
      expect(queue.length).toBe(1); // only processed once
    });

    it("processes different ledger events independently", async () => {
      const handler = createHorizonEventHandler({ secret: TEST_SECRET }, idempotency, queue);
      const p1 = makePayload({ id: "ledger-evt-1" });
      const p2 = makePayload({ id: "ledger-evt-2" });
      await handler(makeRequest(p1), new MockResponse());
      await handler(makeRequest(p2), new MockResponse());
      expect(queue.length).toBe(2);
    });
  });

  describe("invalid request body", () => {
    it("returns 400 for malformed JSON body", async () => {
      const handler = createHorizonEventHandler({ secret: TEST_SECRET }, idempotency, queue);
      const rawBody = Buffer.from("not valid json {{{");
      const req: HorizonEventRequest = {
        rawBody,
        headers: { "x-stellar-signature": computeHorizonSignature(TEST_SECRET, rawBody) },
      };
      const res = new MockResponse();
      const result = await handler(req, res);
      expect(res.statusCode).toBe(400);
      expect(result.reason).toBe("invalid_json");
    });

    it("returns 400 when payload data field is missing", async () => {
      const handler = createHorizonEventHandler({ secret: TEST_SECRET }, idempotency, queue);
      const badPayload = { id: "evt-1", timestamp: Math.floor(Date.now() / 1000), type: "payment" };
      const rawBody = Buffer.from(JSON.stringify(badPayload));
      const req: HorizonEventRequest = {
        rawBody,
        headers: { "x-stellar-signature": computeHorizonSignature(TEST_SECRET, rawBody) },
      };
      const res = new MockResponse();
      const result = await handler(req, res);
      expect(res.statusCode).toBe(400);
      expect(result.reason).toBe("invalid_payload");
    });

    it("returns 400 when payload data field is an array", async () => {
      const handler = createHorizonEventHandler({ secret: TEST_SECRET }, idempotency, queue);
      const badPayload = { id: "evt-2", timestamp: Math.floor(Date.now() / 1000), type: "payment", data: [1, 2, 3] };
      const rawBody = Buffer.from(JSON.stringify(badPayload));
      const req: HorizonEventRequest = {
        rawBody,
        headers: { "x-stellar-signature": computeHorizonSignature(TEST_SECRET, rawBody) },
      };
      const res = new MockResponse();
      const result = await handler(req, res);
      expect(res.statusCode).toBe(400);
      expect(result.reason).toBe("invalid_payload");
    });
  });

  describe("HorizonEventQueue", () => {
    it("peek() returns all enqueued events", async () => {
      const q = new HorizonEventQueue();
      const h = createHorizonEventHandler({ secret: TEST_SECRET }, new HorizonIdempotencyStore(), q);
      const p1 = makePayload({ id: "q-evt-1" });
      const p2 = makePayload({ id: "q-evt-2" });
      await h(makeRequest(p1), new MockResponse());
      await h(makeRequest(p2), new MockResponse());
      const events = q.peek();
      expect(events).toHaveLength(2);
      expect(events[0].id).toBe("q-evt-1");
    });
  });

  describe("HorizonEventHandler class (OO interface)", () => {
    it("create() returns a handler with a working middleware()", async () => {
      const h = HorizonEventHandler.create({ secret: TEST_SECRET });
      const mw = h.middleware();
      const payload = makePayload();
      const res = new MockResponse();
      const result = await mw(makeRequest(payload), res);
      expect(res.statusCode).toBe(202);
      expect(result.accepted).toBe(true);
    });
  });
});

// ---------------------------------------------------------------------------
// createHorizonEventHandler — injectable clock (now option)
// ---------------------------------------------------------------------------

describe("createHorizonEventHandler — injectable clock (now option)", () => {
  // Fixed clock: no jest fake timers are used anywhere in this block.
  const FIXED_NOW_MS = 1_700_000_000_000;
  const FIXED_NOW_SEC = 1_700_000_000;

  it("accepts an event whose age is exactly maxAgeSeconds (boundary)", async () => {
    const handler = createHorizonEventHandler(
      { secret: TEST_SECRET, maxAgeSeconds: 300, now: () => FIXED_NOW_MS },
      new HorizonIdempotencyStore(), new HorizonEventQueue()
    );
    const payload = makePayload({ timestamp: FIXED_NOW_SEC - 300 });
    const res = new MockResponse();
    const result = await handler(makeRequest(payload), res);
    expect(res.statusCode).toBe(202);
    expect(result.accepted).toBe(true);
    expect(result.reason).toBeUndefined();
  });

  it("rejects an event whose age is maxAgeSeconds + 1", async () => {
    const handler = createHorizonEventHandler(
      { secret: TEST_SECRET, maxAgeSeconds: 300, now: () => FIXED_NOW_MS },
      new HorizonIdempotencyStore(), new HorizonEventQueue()
    );
    const payload = makePayload({ timestamp: FIXED_NOW_SEC - 301 });
    const res = new MockResponse();
    const result = await handler(makeRequest(payload), res);
    expect(res.statusCode).toBe(400);
    expect(result.accepted).toBe(false);
    expect(result.reason).toBe("replay_attack");
  });

  it("accepts an event whose timestamp is exactly 60 s in the future (skew boundary)", async () => {
    const handler = createHorizonEventHandler(
      { secret: TEST_SECRET, maxAgeSeconds: 300, now: () => FIXED_NOW_MS },
      new HorizonIdempotencyStore(), new HorizonEventQueue()
    );
    const payload = makePayload({ timestamp: FIXED_NOW_SEC + 60 });
    const res = new MockResponse();
    const result = await handler(makeRequest(payload), res);
    expect(res.statusCode).toBe(202);
    expect(result.accepted).toBe(true);
    expect(result.reason).toBeUndefined();
  });

  it("rejects an event whose timestamp is 61 s in the future", async () => {
    const handler = createHorizonEventHandler(
      { secret: TEST_SECRET, maxAgeSeconds: 300, now: () => FIXED_NOW_MS },
      new HorizonIdempotencyStore(), new HorizonEventQueue()
    );
    const payload = makePayload({ timestamp: FIXED_NOW_SEC + 61 });
    const res = new MockResponse();
    const result = await handler(makeRequest(payload), res);
    expect(res.statusCode).toBe(400);
    expect(result.accepted).toBe(false);
    expect(result.reason).toBe("future_timestamp");
  });

  it("passes the clock-derived timestamp to the in-memory idempotency store", async () => {
    class TimestampCapturingStore extends HorizonIdempotencyStore {
      lastMarkTs: number | null = null;
      mark(eventId: string, ts: number): void {
        this.lastMarkTs = ts;
        super.mark(eventId, ts);
      }
    }
    const store = new TimestampCapturingStore();
    const handler = createHorizonEventHandler(
      { secret: TEST_SECRET, now: () => FIXED_NOW_MS },
      store, new HorizonEventQueue()
    );
    // Payload timestamp deliberately differs from the clock to prove the
    // handler hands the store the clock-derived value, not the payload's.
    const payload = makePayload({ timestamp: FIXED_NOW_SEC - 10 });
    await handler(makeRequest(payload), new MockResponse());
    expect(store.lastMarkTs).toBe(FIXED_NOW_SEC);
  });

  it("passes the clock-derived timestamp to the Redis idempotency store", async () => {
    const setCalls: Array<{ key: string; value: string; ttl: number }> = [];
    const mockRedis = {
      async set(key: string, value: string, _ex: "EX", ttl: number, _nx: "NX"): Promise<string | null> {
        setCalls.push({ key, value, ttl });
        return "OK";
      },
      async exists(): Promise<number> { return 0; },
    };
    const store = new RedisIdempotencyStore(mockRedis as never);
    const handler = createHorizonEventHandler(
      { secret: TEST_SECRET, now: () => FIXED_NOW_MS },
      store, new HorizonEventQueue()
    );
    const payload = makePayload({ timestamp: FIXED_NOW_SEC - 10 });
    await handler(makeRequest(payload), new MockResponse());
    expect(setCalls).toHaveLength(1);
    expect(setCalls[0].value).toBe(String(FIXED_NOW_SEC));
  });

  it("accepts a current-timestamp event when now is not supplied (default clock)", async () => {
    const handler = createHorizonEventHandler(
      { secret: TEST_SECRET, maxAgeSeconds: 300 },
      new HorizonIdempotencyStore(), new HorizonEventQueue()
    );
    const payload = makePayload({ timestamp: Math.floor(Date.now() / 1000) });
    const res = new MockResponse();
    const result = await handler(makeRequest(payload), res);
    expect(res.statusCode).toBe(202);
    expect(result.accepted).toBe(true);
    expect(result.reason).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// RedisIdempotencyStore — mock Redis unit tests
// ---------------------------------------------------------------------------

describe("RedisIdempotencyStore", () => {
  // Minimal mock Redis that supports set() with NX / EX and exists()
  function makeMockRedis() {
    const store = new Map<string, string>();
    return {
      async set(
        key: string,
        value: string,
        ex: "EX",
        _ttl: number,
        nx: "NX"
      ): Promise<string | null> {
        void ex; void nx;
        if (store.has(key)) return null; // NX: key already exists
        store.set(key, value);
        return "OK";
      },
      async exists(key: string): Promise<number> {
        return store.has(key) ? 1 : 0;
      },
      store,
    };
  }

  it("hasAndMark returns false (not duplicate) on first call and stores the key", async () => {
    const redis = makeMockRedis();
    const idempotency = new RedisIdempotencyStore(redis as never);
    const isDuplicate = await idempotency.hasAndMark("evt-redis-1", 1000);
    expect(isDuplicate).toBe(false);
    // Key should now exist in the store
    expect(redis.store.has("horizon:idempotency:evt-redis-1")).toBe(true);
  });

  it("hasAndMark returns true (duplicate) when key already exists", async () => {
    const redis = makeMockRedis();
    const idempotency = new RedisIdempotencyStore(redis as never);
    await idempotency.hasAndMark("evt-redis-2", 1000);
    const isDuplicate = await idempotency.hasAndMark("evt-redis-2", 1000);
    expect(isDuplicate).toBe(true);
  });

  it("has() returns false for unseen event", async () => {
    const redis = makeMockRedis();
    const idempotency = new RedisIdempotencyStore(redis as never);
    expect(await idempotency.has("evt-redis-unseen")).toBe(false);
  });

  it("has() returns true after mark()", async () => {
    const redis = makeMockRedis();
    const idempotency = new RedisIdempotencyStore(redis as never);
    await idempotency.mark("evt-redis-3", 1000);
    expect(await idempotency.has("evt-redis-3")).toBe(true);
  });

  it("uses SET NX EX — second hasAndMark does not overwrite first value", async () => {
    const redis = makeMockRedis();
    const idempotency = new RedisIdempotencyStore(redis as never);
    await idempotency.hasAndMark("evt-redis-4", 1000);
    // A second call with a different timestamp should not change the stored value
    await idempotency.hasAndMark("evt-redis-4", 9999);
    expect(redis.store.get("horizon:idempotency:evt-redis-4")).toBe("1000");
  });

  it("respects custom keyPrefix", async () => {
    const redis = makeMockRedis();
    const idempotency = new RedisIdempotencyStore(redis as never, { keyPrefix: "custom:" });
    await idempotency.hasAndMark("evt-5", 1000);
    expect(redis.store.has("custom:evt-5")).toBe(true);
  });
});
