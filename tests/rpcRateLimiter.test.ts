/**
 * Tests for the Stellar RPC / Horizon rate limiter middleware.
 */

import {
  createRpcRateLimiter,
  RpcRateLimiter,
  RpcRequest,
  _resetUnknownIdentifierWarning,
  _resetTrustProxyWarning,
  validateTierName,
  computeBucketTtlSeconds,
  type RpcRateLimiterConfig,
} from "../src/rpcRateLimiter.js";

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
    if (tokens >= 1) {
      tokens -= 1;
      allowed = 1;
    } else {
      retryAfter = Math.ceil((1 - tokens) / rate);
    }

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

  status(code: number): this {
    this.statusCode = code;
    return this;
  }
  setHeader(name: string, value: string | number): void {
    this.headers[name] = value;
  }
  end(body?: string): void {
    if (body) this.body = body;
  }
}

function makeReq(ip = "127.0.0.1"): RpcRequest {
  return { headers: {}, ip };
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("createRpcRateLimiter", () => {
  let redis: MockRedis;

  beforeEach(() => {
    redis = new MockRedis();
  });

  describe("public tier (60 req/min)", () => {
    it("allows requests within the bucket", async () => {
      const mw = createRpcRateLimiter("soroban-rpc", "public", redis as never);
      const res = new MockResponse();
      let next = false;
      await mw(makeReq(), res, () => {
        next = true;
      });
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
      await mw(makeReq("10.0.0.1"), res, () => {
        next = true;
      });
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

    it("sets the standard Retry-After header on 429 with the same value as X-RateLimit-Retry-After", async () => {
      const mw = createRpcRateLimiter("soroban-rpc", "public", redis as never);
      for (let i = 0; i < 60; i++) await mw(makeReq("10.0.0.21"), new MockResponse(), () => {});
      const res = new MockResponse();
      await mw(makeReq("10.0.0.21"), res, () => {});
      expect(res.statusCode).toBe(429);
      expect(res.headers["Retry-After"]).toBe(res.headers["X-RateLimit-Retry-After"]);
      expect(typeof res.headers["Retry-After"]).toBe("number");
      expect(res.headers["Retry-After"] as number).toBeGreaterThan(0);
    });

    it("sets neither Retry-After nor X-RateLimit-Retry-After on an allowed request", async () => {
      const mw = createRpcRateLimiter("soroban-rpc", "public", redis as never);
      const res = new MockResponse();
      await mw(makeReq("10.0.0.22"), res, () => {});
      expect(res.statusCode).toBe(200);
      expect(res.headers["Retry-After"]).toBeUndefined();
      expect(res.headers["X-RateLimit-Retry-After"]).toBeUndefined();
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
      await mw(makeReq("10.0.0.11"), res, () => {
        next = true;
      });
      expect(next).toBe(true);
    });
  });

  describe("authenticated tier (300 req/min)", () => {
    it("allows 300 requests before rate limiting", async () => {
      const mw = createRpcRateLimiter("horizon", "authenticated", redis as never);
      for (let i = 0; i < 300; i++) {
        const res = new MockResponse();
        let next = false;
        await mw(makeReq("auth-user"), res, () => {
          next = true;
        });
        expect(next).toBe(true);
      }
      const res = new MockResponse();
      let next = false;
      await mw(makeReq("auth-user"), res, () => {
        next = true;
      });
      expect(next).toBe(false);
      expect(res.statusCode).toBe(429);
    });
  });

  describe("custom config override", () => {
    it("uses custom maxTokens when provided", async () => {
      const mw = createRpcRateLimiter("soroban-rpc", "public", redis as never, {
        maxTokens: 5,
        refillRate: 5 / 60,
      });
      for (let i = 0; i < 5; i++) await mw(makeReq("custom-ip"), new MockResponse(), () => {});
      const res = new MockResponse();
      let next = false;
      await mw(makeReq("custom-ip"), res, () => {
        next = true;
      });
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
      await expect(
        mw(makeReq(), res, () => {
          next = true;
        })
      ).resolves.not.toThrow();
      expect(next).toBe(true);
    });
  });

  describe("onError hook", () => {
    it("calls onError with the error and context instead of console.error", async () => {
      redis.simulateError(true);
      const errors: Array<{ err: unknown; ctx: { endpoint: string; identifier: string } }> = [];
      const mw = createRpcRateLimiter(
        "soroban-rpc",
        "public",
        redis as never,
        {},
        {
          onError: (err, ctx) => {
            errors.push({ err, ctx });
          },
        }
      );
      const res = new MockResponse();
      let next = false;
      await mw(makeReq("1.2.3.4"), res, () => {
        next = true;
      });
      expect(next).toBe(true); // still fails open by default
      expect(errors).toHaveLength(1);
      expect(errors[0].ctx.endpoint).toBe("soroban-rpc");
      expect(errors[0].ctx.identifier).toBe("1.2.3.4");
      expect(errors[0].err).toBeInstanceOf(Error);
    });

    it("does not break the request path when onError itself throws", async () => {
      redis.simulateError(true);
      const mw = createRpcRateLimiter(
        "soroban-rpc",
        "public",
        redis as never,
        {},
        {
          onError: () => {
            throw new Error("onError exploded");
          },
        }
      );
      const res = new MockResponse();
      let next = false;
      await expect(
        mw(makeReq(), res, () => {
          next = true;
        })
      ).resolves.not.toThrow();
      expect(next).toBe(true);
    });
  });

  describe("failOpen: false", () => {
    it("returns 503 and does not call next() when Redis is down and failOpen is false", async () => {
      redis.simulateError(true);
      const mw = createRpcRateLimiter(
        "soroban-rpc",
        "public",
        redis as never,
        {},
        { failOpen: false }
      );
      const res = new MockResponse();
      let next = false;
      await mw(makeReq(), res, () => {
        next = true;
      });
      expect(next).toBe(false);
      expect(res.statusCode).toBe(503);
    });

    it("sets Retry-After: 1 on the 503 response", async () => {
      redis.simulateError(true);
      const mw = createRpcRateLimiter(
        "soroban-rpc",
        "public",
        redis as never,
        {},
        { failOpen: false }
      );
      const res = new MockResponse();
      await mw(makeReq(), res, () => {});
      expect(res.headers["Retry-After"]).toBe(1);
    });

    it("calls onError before returning 503 when failOpen is false", async () => {
      redis.simulateError(true);
      const errors: unknown[] = [];
      const mw = createRpcRateLimiter(
        "soroban-rpc",
        "public",
        redis as never,
        {},
        {
          failOpen: false,
          onError: (err) => {
            errors.push(err);
          },
        }
      );
      const res = new MockResponse();
      await mw(makeReq(), res, () => {});
      expect(res.statusCode).toBe(503);
      expect(errors).toHaveLength(1);
    });
  });

  describe("trustProxy and IP resolution", () => {
    it("uses X-Forwarded-For when trustProxy is true", async () => {
      // Two requests from the same forwarded IP should share a bucket
      const mw = createRpcRateLimiter(
        "soroban-rpc",
        "public",
        redis as never,
        { maxTokens: 1 },
        { trustProxy: true }
      );
      const req1: RpcRequest = { headers: { "x-forwarded-for": "203.0.113.1" } };
      const req2: RpcRequest = { headers: { "x-forwarded-for": "203.0.113.1" } };
      await mw(req1, new MockResponse(), () => {});
      const res = new MockResponse();
      let next = false;
      await mw(req2, res, () => {
        next = true;
      });
      expect(next).toBe(false);
      expect(res.statusCode).toBe(429);
    });

    it("picks the leftmost IP from a comma-separated X-Forwarded-For list", async () => {
      const mw = createRpcRateLimiter(
        "soroban-rpc",
        "public",
        redis as never,
        { maxTokens: 1 },
        { trustProxy: true }
      );
      const req1: RpcRequest = { headers: { "x-forwarded-for": "10.0.0.1, 10.0.0.2, 10.0.0.3" } };
      const req2: RpcRequest = { headers: { "x-forwarded-for": "10.0.0.1" } };
      await mw(req1, new MockResponse(), () => {});
      const res = new MockResponse();
      let next = false;
      await mw(req2, res, () => {
        next = true;
      });
      // Both requests resolve to 10.0.0.1 — second should be rate-limited
      expect(next).toBe(false);
      expect(res.statusCode).toBe(429);
    });

    it("accepts X-Forwarded-For as an array header", async () => {
      const mw = createRpcRateLimiter(
        "soroban-rpc",
        "public",
        redis as never,
        { maxTokens: 1 },
        { trustProxy: true }
      );
      const req1: RpcRequest = { headers: { "x-forwarded-for": ["203.0.113.5", "10.0.0.1"] } };
      await mw(req1, new MockResponse(), () => {});
      const req2: RpcRequest = { headers: { "x-forwarded-for": ["203.0.113.5"] } };
      const res = new MockResponse();
      let next = false;
      await mw(req2, res, () => {
        next = true;
      });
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
      await mw(req2, res, () => {
        next = true;
      });
      expect(next).toBe(false);
      expect(res.statusCode).toBe(429);
    });

    it("uses 'unknown' when no IP can be resolved", async () => {
      const mw = createRpcRateLimiter("soroban-rpc", "public", redis as never, { maxTokens: 1 });
      const req: RpcRequest = { headers: {} }; // no ip, no socket
      await mw(req, new MockResponse(), () => {});
      const res = new MockResponse();
      let next = false;
      await mw(req, res, () => {
        next = true;
      });
      expect(next).toBe(false);
      expect(res.statusCode).toBe(429);
    });
  });

  describe("trustedProxyHops (rightmost X-Forwarded-For selection)", () => {
    /** Runs one request and returns the Redis bucket key the middleware used. */
    async function captureBucketKey(
      options: { trustedProxyHops?: number; trustProxy?: boolean },
      req: RpcRequest,
      endpoint = "hops-ep"
    ): Promise<string> {
      let bucketKey = "";
      const spyRedis = {
        async eval(
          _script: string,
          _numKeys: number,
          key: string,
          _maxTokens: string,
          _refillRate: string,
          _nowMs: string,
          _ttl: string
        ): Promise<[number, number, number]> {
          bucketKey = key;
          return [1, 59, 0];
        },
      };
      const mw = createRpcRateLimiter(
        endpoint,
        "public",
        spyRedis as never,
        { maxTokens: 1 },
        options
      );
      await mw(req, new MockResponse(), () => {});
      expect(bucketKey).not.toBe("");
      return bucketKey;
    }

    it("trustedProxyHops: 1 rate-limits a spoofed X-Forwarded-For by the proxy-appended address", async () => {
      const mw = createRpcRateLimiter(
        "soroban-rpc",
        "public",
        redis as never,
        { maxTokens: 1 },
        {
          trustedProxyHops: 1,
        }
      );
      // Two requests: identical proxy-appended entry (203.0.113.7), different
      // client-supplied spoofs. They must share one bucket.
      const req1: RpcRequest = {
        headers: { "x-forwarded-for": "9.9.9.9, 203.0.113.7" },
        ip: "10.9.9.9",
      };
      const req2: RpcRequest = {
        headers: { "x-forwarded-for": "8.8.4.4, 203.0.113.7" },
        ip: "10.9.9.9",
      };
      await mw(req1, new MockResponse(), () => {});
      const res = new MockResponse();
      let next = false;
      await mw(req2, res, () => {
        next = true;
      });
      expect(next).toBe(false);
      expect(res.statusCode).toBe(429);
    });

    it("trustedProxyHops: 1 keys the bucket on the proxy-appended entry, not the client-supplied one", async () => {
      const req: RpcRequest = { headers: { "x-forwarded-for": "9.9.9.9, 203.0.113.7" } };
      const key = await captureBucketKey({ trustedProxyHops: 1 }, req, "hops-key");
      expect(key).toBe("rl:hops-key:public:203.0.113.7");
    });

    it("trustedProxyHops works without trustProxy and with an array-form X-Forwarded-For header", async () => {
      const req: RpcRequest = {
        headers: { "x-forwarded-for": ["9.9.9.9, 203.0.113.7"] },
        ip: "10.9.9.9",
      };
      const key = await captureBucketKey({ trustedProxyHops: 1 }, req, "hops-array");
      expect(key).toBe("rl:hops-array:public:203.0.113.7");
    });

    it("trustedProxyHops: 2 selects the entry two positions from the right", async () => {
      const req: RpcRequest = {
        headers: { "x-forwarded-for": "9.9.9.9, 198.51.100.3, 203.0.113.7" },
      };
      const key = await captureBucketKey({ trustedProxyHops: 2 }, req, "hops-two");
      expect(key).toBe("rl:hops-two:public:198.51.100.3");
    });

    it("trustedProxyHops larger than the list length falls back to the socket address", async () => {
      const req: RpcRequest = {
        headers: { "x-forwarded-for": "9.9.9.9, 203.0.113.7" },
        socket: { remoteAddress: "192.168.1.9" },
      };
      const key = await captureBucketKey({ trustedProxyHops: 5 }, req, "hops-short");
      expect(key).toBe("rl:hops-short:public:192.168.1.9");
    });

    it("trustedProxyHops falls back to the socket address when the header is absent", async () => {
      const req: RpcRequest = { headers: {}, ip: "10.0.0.77" };
      const key = await captureBucketKey({ trustedProxyHops: 1 }, req, "hops-absent");
      expect(key).toBe("rl:hops-absent:public:10.0.0.77");
    });

    it("trustedProxyHops takes precedence over the trustProxy leftmost behaviour", async () => {
      const req: RpcRequest = { headers: { "x-forwarded-for": "9.9.9.9, 203.0.113.7" } };
      const key = await captureBucketKey(
        { trustProxy: true, trustedProxyHops: 1 },
        req,
        "hops-prec"
      );
      expect(key).toBe("rl:hops-prec:public:203.0.113.7");
    });

    it("throws a TypeError for a non-integer or non-positive trustedProxyHops", () => {
      expect(() =>
        createRpcRateLimiter(
          "soroban-rpc",
          "public",
          redis as never,
          { maxTokens: 1 },
          { trustedProxyHops: 0 }
        )
      ).toThrow(TypeError);
      expect(() =>
        createRpcRateLimiter(
          "soroban-rpc",
          "public",
          redis as never,
          { maxTokens: 1 },
          { trustedProxyHops: 1.5 }
        )
      ).toThrow(TypeError);
      expect(() =>
        createRpcRateLimiter(
          "soroban-rpc",
          "public",
          redis as never,
          { maxTokens: 1 },
          { trustedProxyHops: Number.NaN }
        )
      ).toThrow(TypeError);
    });

    it("warns exactly once per process that the trustProxy leftmost value is spoofable", async () => {
      _resetTrustProxyWarning();
      const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
      try {
        const mw = createRpcRateLimiter(
          "soroban-rpc",
          "public",
          redis as never,
          { maxTokens: 60 },
          {
            trustProxy: true,
          }
        );
        const req: RpcRequest = { headers: { "x-forwarded-for": "203.0.113.1" } };
        await mw(req, new MockResponse(), () => {});
        await mw(req, new MockResponse(), () => {});
        const spoofableCalls = warn.mock.calls.filter((args) =>
          String(args[0]).includes("spoofable")
        );
        expect(spoofableCalls).toHaveLength(1);
        expect(String(spoofableCalls[0][0])).toContain("trustedProxyHops");
      } finally {
        warn.mockRestore();
      }
    });

    it("does not log the leftmost spoofability warning when trustedProxyHops is set", async () => {
      _resetTrustProxyWarning();
      const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
      try {
        const mw = createRpcRateLimiter(
          "soroban-rpc",
          "public",
          redis as never,
          { maxTokens: 60 },
          {
            trustedProxyHops: 1,
          }
        );
        const req: RpcRequest = { headers: { "x-forwarded-for": "9.9.9.9, 203.0.113.7" } };
        await mw(req, new MockResponse(), () => {});
        expect(
          warn.mock.calls.filter((args) => String(args[0]).includes("spoofable"))
        ).toHaveLength(0);
      } finally {
        warn.mockRestore();
      }
    });
  });

  describe("bucket key TTL", () => {
    interface CapturedEval {
      key: string;
      maxTokens: string;
      refillRate: string;
      ttl: string;
    }

    async function captureEvalArgs(
      endpoint: string,
      tier: string,
      config?: Partial<RpcRateLimiterConfig>
    ): Promise<CapturedEval> {
      const captured: CapturedEval[] = [];
      const spyRedis = {
        async eval(
          _script: string,
          _numKeys: number,
          key: string,
          maxTokens: string,
          refillRate: string,
          _nowMs: string,
          ttl: string
        ): Promise<[number, number, number]> {
          captured.push({ key, maxTokens, refillRate, ttl });
          return [1, 59, 0];
        },
      };
      const mw = createRpcRateLimiter(endpoint, tier, spyRedis as never, config);
      await mw(makeReq("ttl-ip"), new MockResponse(), () => {});
      expect(captured).toHaveLength(1);
      return captured[0];
    }

    it("sends the full refill time (not windowSeconds * 2) as the TTL argument for a slow refill config", async () => {
      // maxTokens 100 at 0.01 tokens/s takes 10,000 s to refill; window is 60 s.
      const args = await captureEvalArgs("ttl-slow", "public", {
        maxTokens: 100,
        refillRate: 0.01,
        windowSeconds: 60,
      });
      expect(args.ttl).toBe("10000");
      expect(args.maxTokens).toBe("100");
      expect(args.refillRate).toBe("0.01");
      // Not the old doubled-window value (120) nor the bare window (60).
      expect(Number(args.ttl)).toBeGreaterThan(120);
    });

    it("uses windowSeconds as the TTL when the bucket refills faster than the window", async () => {
      // ceil(100 / 100) = 1 s < windowSeconds 60 → TTL is the window itself.
      const args = await captureEvalArgs("ttl-fast", "public", {
        maxTokens: 100,
        refillRate: 100,
        windowSeconds: 60,
      });
      expect(args.ttl).toBe("60");
    });

    it("sends a TTL of windowSeconds for the default public tier config", async () => {
      // Defaults: maxTokens 60, refillRate 1 → ceil(60 / 1) = 60 = windowSeconds.
      const args = await captureEvalArgs("ttl-defaults", "public");
      expect(args.ttl).toBe("60");
    });

    it("sends a TTL of windowSeconds for the default authenticated tier config", async () => {
      // Defaults: maxTokens 300, refillRate 5 → ceil(300 / 5) = 60 = windowSeconds.
      const args = await captureEvalArgs("ttl-defaults-auth", "authenticated");
      expect(args.ttl).toBe("60");
    });

    it("computeBucketTtlSeconds returns max(windowSeconds, ceil(maxTokens / refillRate))", () => {
      expect(computeBucketTtlSeconds({ maxTokens: 100, refillRate: 0.01, windowSeconds: 60 })).toBe(
        10000
      );
      expect(computeBucketTtlSeconds({ maxTokens: 100, refillRate: 100, windowSeconds: 60 })).toBe(
        60
      );
      expect(computeBucketTtlSeconds({ maxTokens: 60, refillRate: 1, windowSeconds: 60 })).toBe(60);
      // Fractional refill times round up to a whole second.
      expect(computeBucketTtlSeconds({ maxTokens: 10, refillRate: 4, windowSeconds: 2 })).toBe(3);
    });
  });

  describe("Lua script key count", () => {
    it("passes exactly one key to redis.eval (numKeys === 1)", async () => {
      let capturedNumKeys: number | undefined;
      let capturedKeys: string[] = [];

      const spyRedis = {
        async eval(
          _script: string,
          numKeys: number,
          ...args: string[]
        ): Promise<[number, number, number]> {
          capturedNumKeys = numKeys;
          capturedKeys = args.slice(0, numKeys);
          // Return a permissive result so the middleware continues normally
          return [1, 59, 0];
        },
      };

      const mw = createRpcRateLimiter("soroban-rpc", "public", spyRedis as never);
      await mw(makeReq("spy-ip"), new MockResponse(), () => {});

      expect(capturedNumKeys).toBe(1);
      expect(capturedKeys).toHaveLength(1);
      expect(capturedKeys[0]).toBe("rl:soroban-rpc:public:spy-ip");
    });

    it("the second key argument cannot be passed without breaking the test", async () => {
      // This test fails if anyone changes the eval call to pass 2 keys.
      // It mirrors the production guard: numKeys must stay 1.
      let numKeysSeen: number | undefined;
      const spyRedis = {
        async eval(
          _script: string,
          numKeys: number,
          ..._args: string[]
        ): Promise<[number, number, number]> {
          numKeysSeen = numKeys;
          return [1, 59, 0];
        },
      };
      const mw = createRpcRateLimiter("horizon", "authenticated", spyRedis as never);
      await mw(makeReq("authenticated-ip"), new MockResponse(), () => {});
      expect(numKeysSeen).toBe(1);
    });
  });

  describe("RpcRateLimiter class (OO interface)", () => {
    it("RpcRateLimiter.create() returns a limiter with a working middleware()", async () => {
      const limiter = RpcRateLimiter.create("soroban-rpc", redis as never, "public");
      const mw = limiter.middleware();
      const res = new MockResponse();
      let called = false;
      await mw(makeReq("oo-test-ip"), res, () => {
        called = true;
      });
      expect(called).toBe(true);
    });

    it("middleware() respects rate limits set via RpcRateLimiter.create()", async () => {
      const limiter = RpcRateLimiter.create("soroban-rpc", redis as never, "public", {
        maxTokens: 2,
      });
      const mw = limiter.middleware();
      await mw(makeReq("oo-ip-2"), new MockResponse(), () => {});
      await mw(makeReq("oo-ip-2"), new MockResponse(), () => {});
      const res = new MockResponse();
      let next = false;
      await mw(makeReq("oo-ip-2"), res, () => {
        next = true;
      });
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
      const limiter = RpcRateLimiter.create("soroban-rpc", redis as never, "public", {
        maxTokens: 2,
      });
      await limiter.check("check-user-2");
      await limiter.check("check-user-2");
      const result = await limiter.check("check-user-2");
      expect(result.allowed).toBe(false);
      expect(result.retryAfter).toBeGreaterThan(0);
    });

    it("check() and middleware() share the same bucket for the same identifier", async () => {
      const limiter = RpcRateLimiter.create("soroban-rpc", redis as never, "public", {
        maxTokens: 2,
      });
      const mw = limiter.middleware();
      // consume one token via middleware, one via check()
      await mw(makeReq("shared-bucket-ip"), new MockResponse(), () => {});
      await limiter.check("shared-bucket-ip");
      // bucket now empty — check() must see allowed=false
      const result = await limiter.check("shared-bucket-ip");
      expect(result.allowed).toBe(false);
    });

    it("check() remaining and retryAfter match the middleware headers for the same call sequence", async () => {
      const limiter = RpcRateLimiter.create("soroban-rpc", redis as never, "public", {
        maxTokens: 3,
      });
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
      const limiter2 = RpcRateLimiter.create("soroban-rpc", redis as never, "public", {
        maxTokens: 3,
      });
      for (let i = 0; i < 3; i++) await limiter2.check("header-match-ip2");
      const checkResult = await limiter2.check("header-match-ip2");
      expect(checkResult.allowed).toBe(false);
      expect(checkResult.remaining).toBe(mwRemaining);
      expect(checkResult.retryAfter).toBe(mwRetryAfter);
    });

    it("check() fails open on Redis error without throwing", async () => {
      redis.simulateError(true);
      const limiter = RpcRateLimiter.create("soroban-rpc", redis as never, "public", {
        maxTokens: 60,
      });
      const result = await limiter.check("some-user");
      expect(result.allowed).toBe(true);
      expect(result.remaining).toBe(60);
      expect(result.retryAfter).toBe(0);
    });

    it("check() calls onError when Redis fails", async () => {
      redis.simulateError(true);
      const errors: unknown[] = [];
      const limiter = RpcRateLimiter.create(
        "soroban-rpc",
        redis as never,
        "public",
        {},
        {
          onError: (err) => {
            errors.push(err);
          },
        }
      );
      const result = await limiter.check("some-user");
      expect(result.allowed).toBe(true);
      expect(errors).toHaveLength(1);
    });
  });

  describe("custom tier support", () => {
    it("creates a limiter with a custom tier name and config and gives it its own bucket", async () => {
      const customConfig = { maxTokens: 5, refillRate: 1, windowSeconds: 60 };
      const mwCustom = createRpcRateLimiter(
        "soroban-rpc",
        "service-to-service",
        redis as never,
        customConfig
      );
      const mwPublic = createRpcRateLimiter("soroban-rpc", "public", redis as never);

      // Exhaust the custom tier bucket for one IP
      for (let i = 0; i < 5; i++) await mwCustom(makeReq("svc-ip"), new MockResponse(), () => {});
      const resCustom = new MockResponse();
      let nextCustom = false;
      await mwCustom(makeReq("svc-ip"), resCustom, () => {
        nextCustom = true;
      });
      expect(nextCustom).toBe(false);
      expect(resCustom.statusCode).toBe(429);

      // The public tier bucket for the same IP must still have tokens
      const resPublic = new MockResponse();
      let nextPublic = false;
      await mwPublic(makeReq("svc-ip"), resPublic, () => {
        nextPublic = true;
      });
      expect(nextPublic).toBe(true);
    });

    it("custom tier bucket is separate from public and authenticated buckets", async () => {
      const customConfig = { maxTokens: 2, refillRate: 1, windowSeconds: 60 };
      const mwCustom = createRpcRateLimiter("endpoint", "enterprise", redis as never, customConfig);
      const mwAuthenticated = createRpcRateLimiter("endpoint", "authenticated", redis as never);

      // Fill the enterprise tier
      await mwCustom(makeReq("ent-ip"), new MockResponse(), () => {});
      await mwCustom(makeReq("ent-ip"), new MockResponse(), () => {});
      const resEnt = new MockResponse();
      await mwCustom(makeReq("ent-ip"), resEnt, () => {});
      expect(resEnt.statusCode).toBe(429); // enterprise exhausted

      // authenticated tier for same IP is unaffected
      const resAuth = new MockResponse();
      let nextAuth = false;
      await mwAuthenticated(makeReq("ent-ip"), resAuth, () => {
        nextAuth = true;
      });
      expect(nextAuth).toBe(true);
    });

    it("throws TypeError when a custom tier is used without a full config", () => {
      expect(() =>
        createRpcRateLimiter("soroban-rpc", "service-to-service", redis as never)
      ).toThrow(TypeError);

      expect(
        () =>
          createRpcRateLimiter("soroban-rpc", "service-to-service", redis as never, {
            maxTokens: 10,
          })
        // missing refillRate and windowSeconds
      ).toThrow(TypeError);
    });

    it("throws TypeError for an empty tier name", () => {
      expect(() =>
        createRpcRateLimiter("soroban-rpc", "", redis as never, {
          maxTokens: 10,
          refillRate: 1,
          windowSeconds: 60,
        })
      ).toThrow(TypeError);
    });

    it("throws TypeError for a tier name with unsafe characters", () => {
      expect(() =>
        createRpcRateLimiter("soroban-rpc", "bad tier!", redis as never, {
          maxTokens: 10,
          refillRate: 1,
          windowSeconds: 60,
        })
      ).toThrow(TypeError);

      expect(() =>
        createRpcRateLimiter("soroban-rpc", "tier:colon", redis as never, {
          maxTokens: 10,
          refillRate: 1,
          windowSeconds: 60,
        })
      ).toThrow(TypeError);
    });

    it("validateTierName passes for built-in and valid custom tier names", () => {
      expect(() => validateTierName("public")).not.toThrow();
      expect(() => validateTierName("authenticated")).not.toThrow();
      expect(() => validateTierName("service-to-service")).not.toThrow();
      expect(() => validateTierName("enterprise")).not.toThrow();
      expect(() => validateTierName("tier_v2")).not.toThrow();
    });

    it("validateTierName throws for empty or unsafe tier names", () => {
      expect(() => validateTierName("")).toThrow(TypeError);
      expect(() => validateTierName("bad tier")).toThrow(TypeError);
      expect(() => validateTierName("tier:colon")).toThrow(TypeError);
      expect(() => validateTierName("tier*")).toThrow(TypeError);
    });
  });

  // ─── config validation (issue #36) ────────────────────────────────────────
  describe("creation-time config validation (issue #36)", () => {
    const fullConfig = { maxTokens: 10, refillRate: 1, windowSeconds: 60 };

    it("throws TypeError for an empty endpoint string", () => {
      expect(() => createRpcRateLimiter("", "public", redis as never)).toThrow(TypeError);
      expect(() => createRpcRateLimiter("", "custom", redis as never, fullConfig)).toThrow(
        TypeError
      );
    });

    it("throws TypeError for maxTokens: 0 (zero-capacity bucket blocks every request)", () => {
      expect(() =>
        createRpcRateLimiter("ep", "custom", redis as never, {
          maxTokens: 0,
          refillRate: 1,
          windowSeconds: 60,
        })
      ).toThrow(TypeError);
    });

    it("throws TypeError for maxTokens < 0", () => {
      expect(() =>
        createRpcRateLimiter("ep", "custom", redis as never, {
          maxTokens: -5,
          refillRate: 1,
          windowSeconds: 60,
        })
      ).toThrow(TypeError);
    });

    it("throws TypeError for maxTokens: NaN", () => {
      expect(() =>
        createRpcRateLimiter("ep", "custom", redis as never, {
          maxTokens: NaN,
          refillRate: 1,
          windowSeconds: 60,
        })
      ).toThrow(TypeError);
    });

    it("throws TypeError for maxTokens: Infinity", () => {
      expect(() =>
        createRpcRateLimiter("ep", "custom", redis as never, {
          maxTokens: Infinity,
          refillRate: 1,
          windowSeconds: 60,
        })
      ).toThrow(TypeError);
    });

    it("throws TypeError for maxTokens supplied as a string (untyped callers)", () => {
      expect(() =>
        createRpcRateLimiter("ep", "custom", redis as never, {
          maxTokens: "10" as never,
          refillRate: 1,
          windowSeconds: 60,
        })
      ).toThrow(TypeError);
    });

    it("throws TypeError for refillRate: 0 (divides by zero in Lua)", () => {
      expect(() =>
        createRpcRateLimiter("ep", "custom", redis as never, {
          maxTokens: 10,
          refillRate: 0,
          windowSeconds: 60,
        })
      ).toThrow(TypeError);
    });

    it("throws TypeError for refillRate < 0", () => {
      expect(() =>
        createRpcRateLimiter("ep", "custom", redis as never, {
          maxTokens: 10,
          refillRate: -1,
          windowSeconds: 60,
        })
      ).toThrow(TypeError);
    });

    it("throws TypeError for refillRate: NaN", () => {
      expect(() =>
        createRpcRateLimiter("ep", "custom", redis as never, {
          maxTokens: 10,
          refillRate: NaN,
          windowSeconds: 60,
        })
      ).toThrow(TypeError);
    });

    it("throws TypeError for refillRate: Infinity", () => {
      expect(() =>
        createRpcRateLimiter("ep", "custom", redis as never, {
          maxTokens: 10,
          refillRate: Infinity,
          windowSeconds: 60,
        })
      ).toThrow(TypeError);
    });

    it("throws TypeError for windowSeconds: 0", () => {
      expect(() =>
        createRpcRateLimiter("ep", "custom", redis as never, {
          maxTokens: 10,
          refillRate: 1,
          windowSeconds: 0,
        })
      ).toThrow(TypeError);
    });

    it("throws TypeError for windowSeconds < 0", () => {
      expect(() =>
        createRpcRateLimiter("ep", "custom", redis as never, {
          maxTokens: 10,
          refillRate: 1,
          windowSeconds: -60,
        })
      ).toThrow(TypeError);
    });

    it("throws TypeError for windowSeconds: NaN", () => {
      expect(() =>
        createRpcRateLimiter("ep", "custom", redis as never, {
          maxTokens: 10,
          refillRate: 1,
          windowSeconds: NaN,
        })
      ).toThrow(TypeError);
    });

    it("throws TypeError for a typo'd built-in tier name used as a custom tier without full config", () => {
      // "Public" (capital P) is not a built-in tier, so it needs a full config
      expect(() => createRpcRateLimiter("ep", "Public", redis as never)).toThrow(TypeError);
    });

    it("the TypeError message names the offending field", () => {
      let err: unknown;
      try {
        createRpcRateLimiter("ep", "custom", redis as never, {
          maxTokens: 10,
          refillRate: 0,
          windowSeconds: 60,
        });
      } catch (e) {
        err = e;
      }
      expect(err).toBeInstanceOf(TypeError);
      expect((err as TypeError).message).toMatch(/refillRate/);
    });

    it("a valid partial config override on a built-in tier still passes (only maxTokens overridden)", () => {
      expect(() =>
        createRpcRateLimiter("soroban-rpc", "public", redis as never, { maxTokens: 120 })
      ).not.toThrow();
    });

    it("a fully valid custom config does not throw", () => {
      expect(() =>
        createRpcRateLimiter("ep", "enterprise", redis as never, {
          maxTokens: 1000,
          refillRate: 10,
          windowSeconds: 60,
        })
      ).not.toThrow();
    });
  });
});
