/**
 * Hono middleware adapter for RpcRateLimiter.
 *
 * Usage:
 *   import { honoRateLimiter } from 'soroban-ts-sdk';
 *   app.use('/rpc/*', honoRateLimiter(limiter, { identify: (c) => c.req.header('x-user-id') ?? c.env.cf?.ip ?? 'unknown' }));
 *
 * `identify` is required because the client address in Hono varies by runtime
 * (Node, Bun, Cloudflare Workers) and there is no single safe default.
 *
 * On rejection the adapter returns a 429 JSON response with the same
 * X-RateLimit-* headers as the Express middleware.
 */

import type { RpcRateLimiter } from "../rpcRateLimiter.js";

/**
 * Minimal structural interface for the parts of the Hono context used here.
 * No runtime dependency on the `hono` package is needed.
 */
export interface HonoContext {
  json(data: unknown, status?: number): HonoResponse;
  header(name: string, value: string): void;
  /** Hono's next() — call it to pass control to the next handler. */
}

// eslint-disable-next-line @typescript-eslint/no-empty-object-type
export interface HonoResponse {
  // Hono responses are plain Response objects; we type this opaquely.
  // The index signature allows test doubles and real Hono Responses alike.
  [key: string]: unknown;
}

export type HonoNext = () => Promise<HonoResponse | void>;

export interface HonoRateLimiterOptions {
  /**
   * Returns the client identifier from the Hono context.
   * Required — the client address differs between Node, Bun and Workers.
   *
   * @example (c) => c.req.header('x-forwarded-for') ?? c.env.cf?.ip ?? 'unknown'
   */
  identify: (c: HonoContext) => string;
}

/**
 * Returns a Hono middleware handler that rate-limits requests using the given
 * RpcRateLimiter. When the limit is exceeded it returns a 429 JSON response
 * with X-RateLimit-* headers matching those set by the Express middleware.
 *
 * When `identify` throws, the error propagates to Hono's error boundary — the
 * adapter does not swallow it.
 *
 * @param limiter  - An RpcRateLimiter instance (created via RpcRateLimiter.create).
 * @param options  - `identify` callback (required).
 */
export function honoRateLimiter(
  limiter: RpcRateLimiter,
  options: HonoRateLimiterOptions
): (c: HonoContext, next: HonoNext) => Promise<HonoResponse | void> {
  return async (c: HonoContext, next: HonoNext): Promise<HonoResponse | void> => {
    const identifier = options.identify(c);
    const result = await limiter.check(identifier);

    c.header("X-RateLimit-Remaining", String(result.remaining));

    if (!result.allowed) {
      c.header("X-RateLimit-Retry-After", String(result.retryAfter));
      return c.json(
        {
          error: "Too Many Requests",
          retryAfter: result.retryAfter,
        },
        429
      );
    }

    return next();
  };
}
