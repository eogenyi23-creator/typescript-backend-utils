/**
 * Tests for the Fastify rate-limiter adapter (src/adapters/fastify.ts).
 */

import { fastifyRateLimiter, FastifyRequest, FastifyReply } from "../../src/adapters/fastify.js";
import { RpcRateLimiter } from "../../src/rpcRateLimiter.js";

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

  simulateError(): void {
    (this as unknown as Record<string, unknown>).eval = async () => {
      throw new Error("Redis connection refused");
    };
  }
}

// ---------------------------------------------------------------------------
// Fake Fastify request / reply
// ---------------------------------------------------------------------------

class FakeRequest implements FastifyRequest {
  constructor(public ip: string = "127.0.0.1") {}
}

class FakeReply implements FastifyReply {
  statusCode = 200;
  sentBody: unknown = undefined;
  readonly headers: Record<string, string | number> = {};

  header(name: string, value: string | number): this {
    this.headers[name] = value;
    return this;
  }

  code(statusCode: number): this {
    this.statusCode = statusCode;
    return this;
  }

  send(payload: unknown): this {
    this.sentBody = payload;
    return this;
  }
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("fastifyRateLimiter", () => {
  let redis: MockRedis;
  let limiter: RpcRateLimiter;

  beforeEach(() => {
    redis = new MockRedis();
    limiter = RpcRateLimiter.create("soroban-rpc", redis as never, "public", { maxTokens: 3 });
  });

  it("returns void (calls nothing) and sets X-RateLimit-Remaining for an allowed request", async () => {
    const handler = fastifyRateLimiter(limiter);
    const req = new FakeRequest("10.0.0.1");
    const reply = new FakeReply();
    const result = await handler(req, reply);
    expect(result).toBeUndefined();
    expect(reply.statusCode).toBe(200);
    expect(reply.sentBody).toBeUndefined();
    expect(reply.headers["X-RateLimit-Remaining"]).toBeDefined();
  });

  it("returns the reply with status 429 when the bucket is exhausted", async () => {
    const handler = fastifyRateLimiter(limiter);
    const ip = "10.0.0.2";
    for (let i = 0; i < 3; i++) {
      await handler(new FakeRequest(ip), new FakeReply());
    }
    const reply = new FakeReply();
    const result = await handler(new FakeRequest(ip), reply);
    expect(result).toBe(reply);
    expect(reply.statusCode).toBe(429);
    expect((reply.sentBody as Record<string, unknown>)["error"]).toBe("Too Many Requests");
  });

  it("sets X-RateLimit-Retry-After on a 429 reply", async () => {
    const handler = fastifyRateLimiter(limiter);
    const ip = "10.0.0.3";
    for (let i = 0; i < 3; i++) await handler(new FakeRequest(ip), new FakeReply());
    const reply = new FakeReply();
    await handler(new FakeRequest(ip), reply);
    expect(reply.headers["X-RateLimit-Retry-After"]).toBeDefined();
    expect(Number(reply.headers["X-RateLimit-Retry-After"])).toBeGreaterThan(0);
  });

  it("uses request.ip as the default identifier", async () => {
    const handler = fastifyRateLimiter(limiter);
    // All 3 tokens consumed on ip A — ip B should still be allowed
    const ipA = "192.168.1.1";
    const ipB = "192.168.1.2";
    for (let i = 0; i < 3; i++) await handler(new FakeRequest(ipA), new FakeReply());
    const replyB = new FakeReply();
    const resultB = await handler(new FakeRequest(ipB), replyB);
    expect(resultB).toBeUndefined(); // allowed — no early return
    expect(replyB.statusCode).toBe(200);
  });

  it("uses a custom identify function when provided", async () => {
    const handler = fastifyRateLimiter(limiter, {
      identify: (req) => `user:${req.ip}`,
    });
    const ip = "10.0.1.1";
    for (let i = 0; i < 3; i++) await handler(new FakeRequest(ip), new FakeReply());
    const reply = new FakeReply();
    const result = await handler(new FakeRequest(ip), reply);
    expect(result).toBe(reply);
    expect(reply.statusCode).toBe(429);
  });

  it("propagates errors thrown by identify", async () => {
    const handler = fastifyRateLimiter(limiter, {
      identify: () => {
        throw new Error("identify failed");
      },
    });
    await expect(handler(new FakeRequest(), new FakeReply())).rejects.toThrow("identify failed");
  });
});
