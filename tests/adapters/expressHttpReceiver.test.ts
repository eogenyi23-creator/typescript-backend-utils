/**
 * Integration test for the Node http receiver example
 * (examples/horizon-event-receiver.ts pattern).
 *
 * Starts a real http server on an ephemeral port, posts a signed event,
 * and asserts the response code.  Also tests that a tampered event gets 401.
 */

import { createServer, IncomingMessage, ServerResponse } from "http";
import { AddressInfo } from "net";
import {
  HorizonEventHandler,
  HorizonIdempotencyStore,
  HorizonEventQueue,
  computeHorizonSignature,
  HorizonEventPayload,
} from "../../src/horizonEventHandler.js";

// ---------------------------------------------------------------------------
// Minimal Node http receiver (mirrors examples/horizon-event-receiver.ts)
// ---------------------------------------------------------------------------

function readBody(req: IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

function startReceiver(handler: HorizonEventHandler): Promise<{ port: number; close: () => Promise<void> }> {
  return new Promise((resolve, reject) => {
    const srv = createServer(async (req: IncomingMessage, res: ServerResponse) => {
      if (req.method !== "POST" || req.url !== "/horizon/events") {
        res.writeHead(404).end();
        return;
      }

      let rawBody: Buffer;
      try {
        rawBody = await readBody(req);
      } catch {
        res.writeHead(400).end("Bad Request");
        return;
      }

      let statusCode = 200;
      const responseAdapter = {
        status(code: number) { statusCode = code; return responseAdapter; },
        json(body: unknown) {
          res.writeHead(statusCode, { "Content-Type": "application/json" });
          res.end(JSON.stringify(body));
        },
        end(body?: string) {
          res.writeHead(statusCode);
          res.end(body ?? "");
        },
      };

      await handler.middleware()(
        { rawBody, headers: req.headers as Record<string, string | string[] | undefined> },
        responseAdapter
      );
    });

    srv.listen(0, "127.0.0.1", () => {
      const { port } = srv.address() as AddressInfo;
      resolve({
        port,
        close: () => new Promise((r, j) => srv.close((e) => (e ? j(e) : r()))),
      });
    });
    srv.on("error", reject);
  });
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const SECRET = "http-receiver-test-secret";

function makePayload(): HorizonEventPayload {
  return {
    id: `evt-${Date.now()}-${Math.random().toString(36).slice(2)}`,
    timestamp: Math.floor(Date.now() / 1000),
    type: "payment",
    data: { amount: "50.0", asset: "XLM" },
  };
}

async function postEvent(
  port: number,
  payload: HorizonEventPayload,
  options: { tamper?: boolean; secret?: string } = {}
): Promise<Response> {
  const rawBody = JSON.stringify(payload);
  const bodyBuf = Buffer.from(rawBody, "utf8");
  const signBody = options.tamper ? Buffer.from("tampered_body") : bodyBuf;
  const sig = computeHorizonSignature(options.secret ?? SECRET, signBody);

  return fetch(`http://127.0.0.1:${port}/horizon/events`, {
    method: "POST",
    body: rawBody,
    headers: {
      "content-type": "application/json",
      "x-stellar-signature": sig,
    },
  });
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("Node http receiver (horizon-event-receiver pattern)", () => {
  let port: number;
  let close: () => Promise<void>;
  let queue: HorizonEventQueue;

  beforeAll(async () => {
    queue = new HorizonEventQueue();
    const handler = HorizonEventHandler.create(
      { secret: SECRET },
      new HorizonIdempotencyStore(),
      queue
    );
    ({ port, close } = await startReceiver(handler));
  });

  afterAll(async () => {
    await close();
  });

  it("responds 202 for a valid signed event (fetch test)", async () => {
    const payload = makePayload();
    const res = await postEvent(port, payload);
    expect(res.status).toBe(202);
    queue.dequeue(); // clean up
  });

  it("responds 401 for a tampered event", async () => {
    const payload = makePayload();
    const res = await postEvent(port, payload, { tamper: true });
    expect(res.status).toBe(401);
  });

  it("responds 404 for non-POST or wrong path", async () => {
    const res = await fetch(`http://127.0.0.1:${port}/other`, { method: "GET" });
    expect(res.status).toBe(404);
  });
});
