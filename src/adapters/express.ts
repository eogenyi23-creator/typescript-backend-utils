/**
 * Express adapter for HorizonEventHandler.
 *
 * Usage:
 *   import express from 'express';
 *   import { HorizonEventHandler, expressHorizonHandler } from 'soroban-ts-sdk';
 *
 *   const app = express();
 *   // Mount express.raw() BEFORE the route so rawBody is a Buffer:
 *   app.use('/horizon/events', express.raw({ type: '*\/*' }));
 *
 *   const handler = HorizonEventHandler.create({ secret: process.env.HORIZON_WEBHOOK_SECRET! });
 *   app.post('/horizon/events', expressHorizonHandler(handler));
 *
 * Why express.raw() is required:
 *   The HMAC signature is computed over the exact raw bytes of the request body.
 *   express.json() / express.urlencoded() replace req.body with a parsed object
 *   and discard the raw bytes, making signature verification impossible.
 *   express.raw({ type: '*\/*' }) stores the body as a Buffer in req.body.
 *
 * No runtime dependency on the `express` package — the adapter uses local
 * structural interfaces for the parts of Express touched here.
 */

import type {
  HorizonEventHandler,
  HorizonEventResult,
} from "../horizonEventHandler.js";

// ---------------------------------------------------------------------------
// Minimal structural interfaces (no express dependency)
// ---------------------------------------------------------------------------

/** Structural subset of an Express request used by this adapter. */
export interface ExpressRequest {
  /** Set to a Buffer by express.raw({ type: '*\/*' }) */
  body: unknown;
  headers: Record<string, string | string[] | undefined>;
}

/** Structural subset of an Express response used by this adapter. */
export interface ExpressResponse {
  status(code: number): ExpressResponse;
  json(body: unknown): void;
  end(body?: string): void;
}

/** Express next() error handler. */
export type ExpressNext = (err?: unknown) => void;

// ---------------------------------------------------------------------------
// Adapter
// ---------------------------------------------------------------------------

/**
 * Wraps a `HorizonEventHandler` in a standard Express `(req, res, next)`
 * function.
 *
 * - Reads the raw body from `req.body` (expects `express.raw({ type: '*\/*' })`
 *   to have run first).
 * - Responds 400 when `req.body` is not a Buffer.
 * - Passes unexpected errors to `next(err)` for Express error handling.
 *
 * @param handler - A `HorizonEventHandler` instance.
 * @returns An Express-compatible `(req, res, next) => Promise<void>` handler.
 */
export function expressHorizonHandler(
  handler: HorizonEventHandler
): (req: ExpressRequest, res: ExpressResponse, next: ExpressNext) => Promise<void> {
  const middleware = handler.middleware();

  return async (req: ExpressRequest, res: ExpressResponse, next: ExpressNext): Promise<void> => {
    // Validate that the body is a Buffer (requires express.raw middleware).
    if (!Buffer.isBuffer(req.body)) {
      res.status(400).json({
        error: "Bad Request",
        message: "Request body must be a Buffer. Mount express.raw({ type: '*/*' }) before this route.",
      });
      return;
    }

    try {
      await middleware(
        { rawBody: req.body, headers: req.headers },
        res
      );
    } catch (err) {
      next(err);
    }
  };
}
