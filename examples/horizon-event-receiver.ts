/**
 * Horizon event receiver using Node's built-in `http` module.
 *
 * This example shows how to receive HMAC-signed Horizon event callbacks
 * without any framework dependency.  The raw body is read directly from
 * the request stream and passed to the handler unchanged, so the HMAC
 * signature check works correctly.
 *
 * To use with Express instead, see src/adapters/express.ts and mount
 * express.raw({ type: '*\/*' }) before the route.
 */

import { createServer, IncomingMessage, ServerResponse } from 'http';
import { HorizonEventHandler } from 'soroban-ts-sdk';

const SECRET = process.env['HORIZON_WEBHOOK_SECRET'] ?? 'dev-secret';
const PORT = Number(process.env['PORT'] ?? 3000);
const MAX_BODY_BYTES = 1_048_576;

const handler = HorizonEventHandler.create({
  secret: SECRET,
  onEvent: async (event) => {
    if (event.type === 'payment') {
      console.log('payment received:', event.id, event.data);
    }
  },
});

/** Reads all chunks from an IncomingMessage and returns them as a Buffer. */
async function readBody(req: IncomingMessage, maxBytes: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let totalBytes = 0;
    let tooLarge = false;

    req.on('data', (chunk: Buffer) => {
      if (tooLarge) return;
      totalBytes += chunk.length;
      if (totalBytes > maxBytes) {
        tooLarge = true;
        chunks.length = 0;
        reject(new Error('request_body_too_large'));
        // Keep consuming the request stream without retaining additional data.
        req.resume();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (!tooLarge) resolve(Buffer.concat(chunks, totalBytes));
    });
    req.on('error', (err) => {
      if (!tooLarge) reject(err);
    });
  });
}

const server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
  if (req.method !== 'POST' || req.url !== '/horizon/events') {
    res.writeHead(404).end();
    return;
  }

  const contentLength = Number(req.headers['content-length'] ?? 0);
  if (Number.isFinite(contentLength) && contentLength > MAX_BODY_BYTES) {
    res.writeHead(413).end('Payload Too Large');
    req.resume();
    return;
  }

  let rawBody: Buffer;
  try {
    rawBody = await readBody(req, MAX_BODY_BYTES);
  } catch (err) {
    if (err instanceof Error && err.message === 'request_body_too_large') {
      res.writeHead(413).end('Payload Too Large');
      return;
    }
    res.writeHead(400).end('Bad Request');
    return;
  }

  // Build a minimal response adapter for the handler.
  let statusCode = 200;
  const responseAdapter = {
    status(code: number) { statusCode = code; return responseAdapter; },
    json(body: unknown) {
      res.writeHead(statusCode, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(body));
    },
    end(body?: string) {
      res.writeHead(statusCode);
      res.end(body ?? '');
    },
  };

  await handler.middleware()(
    { rawBody, headers: req.headers as Record<string, string | string[] | undefined> },
    responseAdapter
  );
});

server.listen(PORT, () => {
  console.log(`Horizon event receiver listening on port ${PORT}`);
});
