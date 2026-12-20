/**
 * Tests for the Stellar RPC / Horizon rate limiter middleware.
 */

import { createRpcRateLimiter, RpcRateLimiter, RpcRequest, RpcResponse, _resetUnknownIdentifierWarning } from "../src/rpcRateLimiter.js";

// ---------------------------------------------------------------------------
// Mock Redis
// ---------------------------------------------------------------------------

class MockRedis {
  private store: Map<string, Record<string, string>> = new Map();

  async eval(
    _script: string,
    _numKeys: number,
    key: string,
    maxTokens: string,
    refillRate: string,
    nowMs: string,
    _ttlSec: string
  ): Promise<[number, number, number]> {
    const max = parseFloat(maxTokens);
    const rate = parseFloat(refillRate);
    const now = parseFloat(nowMs);

    const entry = this.store.get(key);
    let tokens = entry ? parseFloat(entry.tokens) : max;
    const lastRefill = entry ? parseFloat(entry.last_refill) : now;

    const elapsed = (now - lastRefill) / 1000;
    tokens = Math.min(max, tokens + elapsed * rate);

    let allowed = 0;
    let retryAfter = 0;
    if (tokens >= 1) { tokens -= 1; allowed = 1; }
    else { retryAfter = Math.ceil((1 - tokens) / rate); }

    this.store.set(key, { tokens: String(tokens), last_refill: String(now) });
    return [allowed, Math.floor(tokens), retryAfter];
  }

  simulateError(should: boolean): void {
    if (should) {
      (this as unknown as Record<string, unknown>).eval = async () => {
        throw new Error("Redis connection refused");
      };
    }
  }
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

class MockResponse {
  statusCode = 200;
  headers: Record<string, string | number> = {};
  body = "";

  status(code: number): this { this.statusCode = code; return this; }
  setHeader(name: string, value: string | number): void { this.headers[name] = value; }
  end(body?: string): void { if (body) this.body = body; }
}

function makeReq(ip = "127.0.0.1"): RpcRequest {
  return { headers: {}, ip };
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("createRpcRateLimiter", () => {
  let redis: MockRedis;

  beforeEach(() => { redis = new MockRedis(); });

  describe("public tier (60 req/min)", () => {
    it("allows requests within the bucket", async () => {
      const mw = createRpcRateLimiter("soroban-rpc", "public", redis as never);
      const res = new MockResponse();
      let next = false;
      await mw(makeReq(), res, () => { next = true; });
      expect(next).toBe(true);
      expect(res.statusCode).toBe(200);
    });

    it("returns 429 after exhausting the 60-token public bucket", async () => {
      const mw = createRpcRateLimiter("soroban-rpc", "public", redis as never);
      for (let i = 0; i < 60; i++) {
        await mw(makeReq("10.0.0.1"), new MockResponse(), () => {});
      }
      const res = new MockResponse();
      let next = false;
      await mw(makeReq("10.0.0.1"), res, () => { next = true; });
      expect(next).toBe(false);
      expect(res.statusCode).toBe(429);
    });

    it("sets X-RateLimit-Retry-After on 429", async () => {
      const mw = createRpcRateLimiter("soroban-rpc", "public", redis as never);
      for (let i = 0; i < 60; i++) await mw(makeReq("10.0.0.2"), new MockResponse(), () => {});
      const res = new MockResponse();
      await mw(makeReq("10.0.0.2"), res, () => {});
      expect(res.statusCode).toBe(429);
      expect(typeof res.headers["X-RateLimit-Retry-After"]).toBe("number");
    });

    it("sets informational rate-limit headers on allowed requests", async () => {
      const mw = createRpcRateLimiter("soroban-rpc", "public", redis as never);
      const res = new MockResponse();
      await mw(makeReq("10.0.0.3"), res, () => {});
      expect(res.headers["X-RateLimit-Limit"]).toBe(60);
      expect(res.headers["X-RateLimit-Window"]).toBe(60);
      expect(typeof res.headers["X-RateLimit-Remaining"]).toBe("number");
    });

    it("tracks separate buckets per IP (Stellar address or user IP)", async () => {
      const mw = createRpcRateLimiter("soroban-rpc", "public", redis as never);
      for (let i = 0; i < 60; i++) await mw(makeReq("10.0.0.10"), new MockResponse(), () => {});
      const res = new MockResponse();
      let next = false;
      await mw(makeReq("10.0.0.11"), res, () => { next = true; });
      expect(next).toBe(true);
    });
  });

  describe("authenticated tier (300 req/min)", () => {
    it("allows 300 requests before rate limiting", async () => {
      const mw = createRpcRateLimiter("horizon", "authenticated", redis as never);
      for (let i = 0; i < 300; i++) {
        const res = new MockResponse();
        let next = false;
        await mw(makeReq("auth-user"), res, () => { next = true; });
        expect(next).toBe(true);
      }
      const res = new MockResponse();
      let next = false;
      await mw(makeReq("auth-user"), res, () => { next = true; });
      expect(next).toBe(false);
      expect(res.statusCode).toBe(429);
    });
  });

  describe("custom config override", () => {
    it("uses custom maxTokens when provided", async () => {
      const mw = createRpcRateLimiter("soroban-rpc", "public", redis as never, { maxTokens: 5, refillRate: 5 / 60 });
      for (let i = 0; i < 5; i++) await mw(makeReq("custom-ip"), new MockResponse(), () => {});
      const res = new MockResponse();
      let next = false;
      await mw(makeReq("custom-ip"), res, () => { next = true; });
      expect(next).toBe(false);
      expect(res.statusCode).toBe(429);
    });
  });

  describe("fail-open on Redis error", () => {
    it("calls next() and does not crash when Redis is unavailable", async () => {
      redis.simulateError(true);
      const mw = createRpcRateLimiter("soroban-rpc", "public", redis as never);
      const res = new MockResponse();
      let next = false;
      await expect(mw(makeReq(), res, () => { next = true; })).resolves.not.toThrow();
      expect(next).toBe(true);
    });
  });

  describe("onError hook", () => {
    it("calls onError with the error and context instead of console.error", async () => {
      redis.simulateError(true);
      const errors: Array<{ err: unknown; ctx: { endpoint: string; identifier: string } }> = [];
      const mw = createRpcRateLimiter("soroban-rpc", "public", redis as never, {}, {
        onError: (err, ctx) => { errors.push({ err, ctx }); },
      });
      const res = new MockResponse();
      let next = false;
      await mw(makeReq("1.2.3.4"), res, () => { next = true; });
      expect(next).toBe(true); // still fails open by default
      expect(errors).toHaveLength(1);
      expect(errors[0].ctx.endpoint).toBe("soroban-rpc");
      expect(errors[0].ctx.identifier).toBe("1.2.3.4");
      expect(errors[0].err).toBeInstanceOf(Error);
    });

    it("does not break the request path when onError itself throws", async () => {
      redis.simulateError(true);
      const mw = createRpcRateLimiter("soroban-rpc", "public", redis as never, {}, {
        onError: () => { throw new Error("onError exploded"); },
      });
      const res = new MockResponse();
      let next = false;
      await expect(mw(makeReq(), res, () => { next = true; })).resolves.not.toThrow();
      expect(next).toBe(true);
    });
  });

  describe("failOpen: false", () => {
    it("returns 503 and does not call next() when Redis is down and failOpen is false", async () => {
      redis.simulateError(true);
      const mw = createRpcRateLimiter("soroban-rpc", "public", redis as never, {}, { failOpen: false });
      const res = new MockResponse();
      let next = false;
      await mw(makeReq(), res, () => { next = true; });
      expect(next).toBe(false);
      expect(res.statusCode).toBe(503);
    });

    it("sets Retry-After: 1 on the 503 response", async () => {
      redis.simulateError(true);
      const mw = createRpcRateLimiter("soroban-rpc", "public", redis as never, {}, { failOpen: false });
      const res = new MockResponse();
      await mw(makeReq(), res, () => {});
      expect(res.headers["Retry-After"]).toBe(1);
    });

    it("calls onError before returning 503 when failOpen is false", async () => {
      redis.simulateError(true);
      const errors: unknown[] = [];
      const mw = createRpcRateLimiter("soroban-rpc", "public", redis as never, {}, {
        failOpen: false,
        onError: (err) => { errors.push(err); },
      });
      const res = new MockResponse();
      await mw(makeReq(), res, () => {});
      expect(res.statusCode).toBe(503);
      expect(errors).toHaveLength(1);
    });
  });

  describe("trustProxy and IP resolution", () => {
    it("uses X-Forwarded-For when trustProxy is true", async () => {
      // Two requests from the same forwarded IP should share a bucket
      const mw = createRpcRateLimiter("soroban-rpc", "public", redis as never, { maxTokens: 1 }, { trustProxy: true });
      const req1: RpcRequest = { headers: { "x-forwarded-for": "203.0.113.1" } };
      const req2: RpcRequest = { headers: { "x-forwarded-for": "203.0.113.1" } };
      await mw(req1, new MockResponse(), () => {});
      const res = new MockResponse();
      let next = false;
      await mw(req2, res, () => { next = true; });
      expect(next).toBe(false);
      expect(res.statusCode).toBe(429);
    });

    it("picks the leftmost IP from a comma-separated X-Forwarded-For list", async () => {
      const mw = createRpcRateLimiter("soroban-rpc", "public", redis as never, { maxTokens: 1 }, { trustProxy: true });
      const req1: RpcRequest = { headers: { "x-forwarded-for": "10.0.0.1, 10.0.0.2, 10.0.0.3" } };
      const req2: RpcRequest = { headers: { "x-forwarded-for": "10.0.0.1" } };
      await mw(req1, new MockResponse(), () => {});
      const res = new MockResponse();
      let next = false;
      await mw(req2, res, () => { next = true; });
      // Both requests resolve to 10.0.0.1 — second should be rate-limited
      expect(next).toBe(false);
      expect(res.statusCode).toBe(429);
    });

    it("accepts X-Forwarded-For as an array header", async () => {
      const mw = createRpcRateLimiter("soroban-rpc", "public", redis as never, { maxTokens: 1 }, { trustProxy: true });
      const req1: RpcRequest = { headers: { "x-forwarded-for": ["203.0.113.5", "10.0.0.1"] } };
      await mw(req1, new MockResponse(), () => {});
      const req2: RpcRequest = { headers: { "x-forwarded-for": ["203.0.113.5"] } };
      const res = new MockResponse();
      let next = false;
      await mw(req2, res, () => { next = true; });
      expect(next).toBe(false);
      expect(res.statusCode).toBe(429);
    });

    it("falls back to socket.remoteAddress when no req.ip", async () => {
      const mw = createRpcRateLimiter("soroban-rpc", "public", redis as never, { maxTokens: 1 });
      const req: RpcRequest = { headers: {}, socket: { remoteAddress: "192.168.1.1" } };
      await mw(req, new MockResponse(), () => {});
      const req2: RpcRequest = { headers: {}, socket: { remoteAddress: "192.168.1.1" } };
      const res = new MockResponse();
      let next = false;
      await mw(req2, res, () => { next = true; });
      expect(next).toBe(false);
      expect(res.statusCode).toBe(429);
    });

    it("uses 'unknown' when no IP can be resolved", async () => {
      const mw = createRpcRateLimiter("soroban-rpc", "public", redis as never, { maxTokens: 1 });
      const req: RpcRequest = { headers: {} }; // no ip, no socket
      await mw(req, new MockResponse(), () => {});
      const res = new MockResponse();
      let next = false;
      await mw(req, res, () => { next = true; });
      expect(next).toBe(false);
      expect(res.statusCode).toBe(429);
    });
  });

  describe("onUnknownIdentifier", () => {
    beforeEach(() => {
      // Reset the once-per-process warning flag between tests
      _resetUnknownIdentifierWarning();
    });

    it("default unknown-bucket keeps today's unknown bucket behaviour", async () => {
      // Two requests with no IP should share the same "unknown" bucket
      const mw = createRpcRateLimiter("soroban-rpc", "public", redis as never, { maxTokens: 1 });
      const reqNoIp: RpcRequest = { headers: {} };
      let next1 = false;
      await mw(reqNoIp, new MockResponse(), () => { next1 = true; });
      expect(next1).toBe(true); // first request allowed (bucket has 1 token)

      const res = new MockResponse();
      let next2 = false;
      await mw(reqNoIp, res, () => { next2 = true; });
      expect(next2).toBe(false); // second request blocked — same "unknown" bucket
      expect(res.statusCode).toBe(429);
    });

    it("strict mode rejects without consuming bucket tokens and without calling Redis", async () => {
      let redisCalled = false;
      const spyRedis = {
        async eval(..._args: unknown[]): Promise<[number, number, number]> {
          redisCalled = true;
          return [1, 59, 0];
        },
      };

      const mw = createRpcRateLimiter(
        "soroban-rpc",
        "public",
        spyRedis as never,
        { maxTokens: 10 },
        { onUnknownIdentifier: "reject" }
      );

      const reqNoIp: RpcRequest = { headers: {} };
      const res = new MockResponse();
      let next = false;
      await mw(reqNoIp, res, () => { next = true; });

      expect(next).toBe(false);
      expect(res.statusCode).toBe(429);
      expect(redisCalled).toBe(false); // Redis must not have been called
    });

    it("strict mode does not share a bucket — a known-IP caller is unaffected", async () => {
      const mw = createRpcRateLimiter(
        "soroban-rpc",
        "public",
        redis as never,
        { maxTokens: 1 },
        { onUnknownIdentifier: "reject" }
      );

      // Reject the unknown-IP request
      const reqNoIp: RpcRequest = { headers: {} };
      const resUnknown = new MockResponse();
      await mw(reqNoIp, resUnknown, () => {});
      expect(resUnknown.statusCode).toBe(429);

      // A request with a real IP should still have its own fresh bucket
      const resKnown = new MockResponse();
      let next = false;
      await mw(makeReq("1.2.3.4"), resKnown, () => { next = true; });
      expect(next).toBe(true);
      expect(resKnown.statusCode).toBe(200);
    });

    it("unknown-bucket logs a warning once per process", async () => {
      const warnings: string[] = [];
      const originalWarn = console.warn;
      console.warn = (msg: string) => { warnings.push(msg); };
      try {
        const mw = createRpcRateLimiter("soroban-rpc", "public", redis as never);
        const reqNoIp: RpcRequest = { headers: {} };
        // Three requests — warning should fire only once
        await mw(reqNoIp, new MockResponse(), () => {});
        await mw(reqNoIp, new MockResponse(), () => {});
        await mw(reqNoIp, new MockResponse(), () => {});
        expect(warnings.filter(w => w.includes("unknown")).length).toBe(1);
      } finally {
        console.warn = originalWarn;
      }
    });
  });

  describe("RpcRateLimiter class (OO interface)", () => {
    it("RpcRateLimiter.create() returns a limiter with a working middleware()", async () => {
      const limiter = RpcRateLimiter.create("soroban-rpc", redis as never, "public");
      const mw = limiter.middleware();
      const res = new MockResponse();
      let called = false;
      await mw(makeReq("oo-test-ip"), res, () => { called = true; });
      expect(called).toBe(true);
    });

    it("middleware() respects rate limits set via RpcRateLimiter.create()", async () => {
      const limiter = RpcRateLimiter.create("soroban-rpc", redis as never, "public", { maxTokens: 2 });
      const mw = limiter.middleware();
      await mw(makeReq("oo-ip-2"), new MockResponse(), () => {});
      await mw(makeReq("oo-ip-2"), new MockResponse(), () => {});
      const res = new MockResponse();
      let next = false;
      await mw(makeReq("oo-ip-2"), res, () => { next = true; });
      expect(next).toBe(false);
      expect(res.statusCode).toBe(429);
    });

    it("check() returns allowed=true for a fresh bucket", async () => {
      const limiter = RpcRateLimiter.create("soroban-rpc", redis as never, "public");
      const result = await limiter.check("check-user-1");
      expect(result.allowed).toBe(true);
      expect(typeof result.remaining).toBe("number");
      expect(result.retryAfter).toBe(0);
    });

    it("check() returns allowed=false after bucket is exhausted", async () => {
      const limiter = RpcRateLimiter.create("soroban-rpc", redis as never, "public", { maxTokens: 2 });
      await limiter.check("check-user-2");
      await limiter.check("check-user-2");
      const result = await limiter.check("check-user-2");
      expect(result.allowed).toBe(false);
      expect(result.retryAfter).toBeGreaterThan(0);
    });

    it("check() and middleware() share the same bucket for the same identifier", async () => {
      const limiter = RpcRateLimiter.create("soroban-rpc", redis as never, "public", { maxTokens: 2 });
      const mw = limiter.middleware();
      // consume one token via middleware, one via check()
      await mw(makeReq("shared-bucket-ip"), new MockResponse(), () => {});
      await limiter.check("shared-bucket-ip");
      // bucket now empty — check() must see allowed=false
      const result = await limiter.check("shared-bucket-ip");
      expect(result.allowed).toBe(false);
    });

    it("check() remaining and retryAfter match the middleware headers for the same call sequence", async () => {
      const limiter = RpcRateLimiter.create("soroban-rpc", redis as never, "public", { maxTokens: 3 });
      const mw = limiter.middleware();

      // consume all 3 tokens via middleware
      for (let i = 0; i < 3; i++) {
        await mw(makeReq("header-match-ip"), new MockResponse(), () => {});
      }
      // 4th via middleware gives 429 — capture headers
      const res = new MockResponse();
      await mw(makeReq("header-match-ip"), res, () => {});
      expect(res.statusCode).toBe(429);
      const mwRetryAfter = res.headers["X-RateLimit-Retry-After"] as number;
      const mwRemaining = res.headers["X-RateLimit-Remaining"] as number;

      // check() on a fresh bucket (different identifier) with 3 tokens, then exhaust
      const limiter2 = RpcRateLimiter.create("soroban-rpc", redis as never, "public", { maxTokens: 3 });
      for (let i = 0; i < 3; i++) await limiter2.check("header-match-ip2");
      const checkResult = await limiter2.check("header-match-ip2");
      expect(checkResult.allowed).toBe(false);
      expect(checkResult.remaining).toBe(mwRemaining);
      expect(checkResult.retryAfter).toBe(mwRetryAfter);
    });

    it("check() fails open on Redis error without throwing", async () => {
      redis.simulateError(true);
      const limiter = RpcRateLimiter.create("soroban-rpc", redis as never, "public", { maxTokens: 60 });
      const result = await limiter.check("some-user");
      expect(result.allowed).toBe(true);
      expect(result.remaining).toBe(60);
      expect(result.retryAfter).toBe(0);
    });

    it("check() calls onError when Redis fails", async () => {
      redis.simulateError(true);
      const errors: unknown[] = [];
      const limiter = RpcRateLimiter.create("soroban-rpc", redis as never, "public", {}, {
        onError: (err) => { errors.push(err); },
      });
      const result = await limiter.check("some-user");
      expect(result.allowed).toBe(true);
      expect(errors).toHaveLength(1);
    });
  });
});
