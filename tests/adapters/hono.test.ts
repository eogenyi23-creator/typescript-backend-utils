/**
 * Tests for the Hono rate-limiter adapter (src/adapters/hono.ts).
 */

import { honoRateLimiter, HonoContext, HonoNext } from "../../src/adapters/hono.js";
import { RpcRateLimiter } from "../../src/rpcRateLimiter.js";

// ---------------------------------------------------------------------------
// Mock Redis (identical shape to rpcRateLimiter tests)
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

  simulateError(): void {
    (this as unknown as Record<string, unknown>).eval = async () => {
      throw new Error("Redis connection refused");
    };
  }
}

// ---------------------------------------------------------------------------
// Fake Hono context
// ---------------------------------------------------------------------------

interface FakeJsonResponse {
  status: number;
  body: unknown;
  headers: Record<string, string>;
  [key: string]: unknown;
}

class FakeHonoContext implements HonoContext {
  readonly headers: Record<string, string> = {};
  jsonResponse: FakeJsonResponse | null = null;
  nextCalled = false;

  json(data: unknown, status = 200): FakeJsonResponse {
    this.jsonResponse = { status, body: data, headers: this.headers };
    return this.jsonResponse;
  }

  header(name: string, value: string): void {
    this.headers[name] = value;
  }
}

function makeNext(ctx: FakeHonoContext): HonoNext {
  return async () => {
    ctx.nextCalled = true;
  };
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("honoRateLimiter", () => {
  let redis: MockRedis;
  let limiter: RpcRateLimiter;

  beforeEach(() => {
    redis = new MockRedis();
    limiter = RpcRateLimiter.create("soroban-rpc", redis as never, "public", { maxTokens: 3 });
  });

  it("calls next() and sets X-RateLimit-Remaining for an allowed request", async () => {
    const middleware = honoRateLimiter(limiter, { identify: () => "user-1" });
    const ctx = new FakeHonoContext();
    await middleware(ctx, makeNext(ctx));
    expect(ctx.nextCalled).toBe(true);
    expect(ctx.jsonResponse).toBeNull();
    expect(ctx.headers["X-RateLimit-Remaining"]).toBeDefined();
  });

  it("returns 429 JSON response when the bucket is exhausted", async () => {
    const middleware = honoRateLimiter(limiter, { identify: () => "user-2" });
    const ctx1 = new FakeHonoContext();
    const ctx2 = new FakeHonoContext();
    const ctx3 = new FakeHonoContext();
    const ctx4 = new FakeHonoContext();
    await middleware(ctx1, makeNext(ctx1));
    await middleware(ctx2, makeNext(ctx2));
    await middleware(ctx3, makeNext(ctx3));
    await middleware(ctx4, makeNext(ctx4));

    expect(ctx4.nextCalled).toBe(false);
    expect(ctx4.jsonResponse).not.toBeNull();
    expect(ctx4.jsonResponse?.status).toBe(429);
    expect((ctx4.jsonResponse?.body as Record<string, unknown>)["error"]).toBe("Too Many Requests");
  });

  it("sets X-RateLimit-Retry-After header on a 429 response", async () => {
    const middleware = honoRateLimiter(limiter, { identify: () => "user-3" });
    for (let i = 0; i < 3; i++) {
      await middleware(new FakeHonoContext(), makeNext(new FakeHonoContext()));
    }
    const ctx = new FakeHonoContext();
    await middleware(ctx, makeNext(ctx));
    expect(ctx.headers["X-RateLimit-Retry-After"]).toBeDefined();
    expect(Number(ctx.headers["X-RateLimit-Retry-After"])).toBeGreaterThan(0);
  });

  it("propagates errors thrown by identify", async () => {
    const middleware = honoRateLimiter(limiter, {
      identify: () => {
        throw new Error("identify failed");
      },
    });
    const ctx = new FakeHonoContext();
    await expect(middleware(ctx, makeNext(ctx))).rejects.toThrow("identify failed");
  });
});
