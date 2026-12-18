/**
 * Tests for the Express adapter for HorizonEventHandler (src/adapters/express.ts).
 */

import {
  expressHorizonHandler,
  ExpressRequest,
  ExpressResponse,
  ExpressNext,
} from "../../src/adapters/express.js";
import {
  HorizonEventHandler,
  HorizonIdempotencyStore,
  HorizonEventQueue,
  computeHorizonSignature,
  HorizonEventPayload,
} from "../../src/horizonEventHandler.js";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const SECRET = "express-adapter-test-secret";

function makePayload(overrides?: Partial<HorizonEventPayload>): HorizonEventPayload {
  return {
    id: `evt-${Date.now()}-${Math.random().toString(36).slice(2)}`,
    timestamp: Math.floor(Date.now() / 1000),
    type: "payment",
    data: { amount: "100.0", asset: "XLM" },
    ...overrides,
  };
}

function makeSignedRequest(
  payload: HorizonEventPayload,
  secret = SECRET,
  extraHeaders: Record<string, string> = {}
): ExpressRequest {
  const rawBody = Buffer.from(JSON.stringify(payload), "utf8");
  return {
    body: rawBody,
    headers: {
      "x-stellar-signature": computeHorizonSignature(secret, rawBody),
      ...extraHeaders,
    },
  };
}

class FakeResponse implements ExpressResponse {
  statusCode = 200;
  body: unknown = undefined;

  status(code: number): this {
    this.statusCode = code;
    return this;
  }

  json(b: unknown): void {
    this.body = b;
  }

  end(b?: string): void {
    this.body = b;
  }
}

function makeHandler(): {
  mw: ReturnType<typeof expressHorizonHandler>;
  idempotency: HorizonIdempotencyStore;
  queue: HorizonEventQueue;
} {
  const idempotency = new HorizonIdempotencyStore();
  const queue = new HorizonEventQueue();
  const handler = HorizonEventHandler.create({ secret: SECRET }, idempotency, queue);
  return { mw: expressHorizonHandler(handler), idempotency, queue };
}

// ---------------------------------------------------------------------------
// expressHorizonHandler tests
// ---------------------------------------------------------------------------

describe("expressHorizonHandler", () => {
  describe("valid signature", () => {
    it("responds 202 for a correctly signed payload", async () => {
      const { mw } = makeHandler();
      const payload = makePayload();
      const req = makeSignedRequest(payload);
      const res = new FakeResponse();
      const next: ExpressNext = jest.fn();

      await mw(req, res, next);

      expect(res.statusCode).toBe(202);
      expect(next).not.toHaveBeenCalled();
    });

    it("enqueues the event for async processing", async () => {
      const { mw, queue } = makeHandler();
      const payload = makePayload();
      await mw(makeSignedRequest(payload), new FakeResponse(), jest.fn());
      expect(queue.length).toBe(1);
      expect(queue.peek()[0].id).toBe(payload.id);
    });
  });

  describe("bad signature", () => {
    it("responds 401 for a tampered body", async () => {
      const { mw } = makeHandler();
      const payload = makePayload();
      const req = makeSignedRequest(payload);
      // Tamper with the body after signing.
      (req as { body: Buffer }).body = Buffer.from('{"tampered":true}');
      const res = new FakeResponse();

      await mw(req, res, jest.fn());

      expect(res.statusCode).toBe(401);
    });

    it("responds 401 for a missing signature header", async () => {
      const { mw } = makeHandler();
      const rawBody = Buffer.from(JSON.stringify(makePayload()), "utf8");
      const req: ExpressRequest = { body: rawBody, headers: {} };
      const res = new FakeResponse();

      await mw(req, res, jest.fn());

      expect(res.statusCode).toBe(401);
    });
  });

  describe("non-Buffer body", () => {
    it("responds 400 when req.body is a string (express.json() was used)", async () => {
      const { mw } = makeHandler();
      const req: ExpressRequest = {
        body: '{"id":"1","timestamp":1000,"type":"payment","data":{}}',
        headers: { "x-stellar-signature": "dummy" },
      };
      const res = new FakeResponse();

      await mw(req, res, jest.fn());

      expect(res.statusCode).toBe(400);
    });

    it("responds 400 when req.body is undefined", async () => {
      const { mw } = makeHandler();
      const req: ExpressRequest = { body: undefined, headers: {} };
      const res = new FakeResponse();

      await mw(req, res, jest.fn());

      expect(res.statusCode).toBe(400);
    });

    it("responds 400 when req.body is a parsed object", async () => {
      const { mw } = makeHandler();
      const req: ExpressRequest = { body: { id: "1" }, headers: {} };
      const res = new FakeResponse();

      await mw(req, res, jest.fn());

      expect(res.statusCode).toBe(400);
    });
  });

  describe("handler throwing", () => {
    it("calls next(err) when the underlying handler throws unexpectedly", async () => {
      // Create a handler whose middleware always throws.
      const brokenHandler = {
        middleware: () => async () => {
          throw new Error("unexpected boom");
        },
      } as unknown as HorizonEventHandler;

      const mw = expressHorizonHandler(brokenHandler);
      const rawBody = Buffer.from(JSON.stringify(makePayload()), "utf8");
      const req: ExpressRequest = {
        body: rawBody,
        headers: { "x-stellar-signature": computeHorizonSignature(SECRET, rawBody) },
      };
      const res = new FakeResponse();
      const next = jest.fn();

      await mw(req, res, next);

      expect(next).toHaveBeenCalledWith(expect.any(Error));
      expect((next.mock.calls[0][0] as Error).message).toMatch(/boom/);
    });
  });
});
