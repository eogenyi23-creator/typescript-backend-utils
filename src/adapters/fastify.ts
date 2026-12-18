/**
 * Fastify preHandler adapter for RpcRateLimiter.
 *
 * Usage:
 *   import { fastifyRateLimiter } from 'soroban-ts-sdk';
 *   server.addHook('preHandler', fastifyRateLimiter(limiter));
 *   // or for a single route:
 *   server.get('/rpc', { preHandler: fastifyRateLimiter(limiter) }, handler);
 *
 * Default `identify` returns `request.ip` (Fastify resolves this via its own
 * trustProxy config). Pass a custom `identify` to use a different identifier
 * (e.g. authenticated user ID).
 *
 * On rejection the adapter sets the X-RateLimit-* headers, replies 429 with a
 * JSON body and returns, so Fastify stops processing further handlers.
 */

import type { RpcRateLimiter } from "../rpcRateLimiter.js";

/**
 * Minimal structural interfaces for the Fastify request and reply objects.
 * No runtime dependency on the `fastify` package is needed.
 */
export interface FastifyRequest {
  ip: string;
}

export interface FastifyReply {
  header(name: string, value: string | number): FastifyReply;
  code(statusCode: number): FastifyReply;
  send(payload: unknown): FastifyReply;
}

export interface FastifyRateLimiterOptions {
  /**
   * Returns the client identifier from the request.
   *
   * Default: `(req) => req.ip`
   *
   * Provide a custom function to use a different identifier, for example an
   * authenticated user ID pulled from a parsed JWT.
   */
  identify?: (req: FastifyRequest) => string;
}

/**
 * Returns an async Fastify preHandler-style function that rate-limits requests
 * using the given RpcRateLimiter.
 *
 * When the limit is exceeded the adapter sets `X-RateLimit-Retry-After`,
 * replies 429 with a JSON body, and returns the reply so Fastify halts the
 * handler chain.
 *
 * When `identify` throws, the error propagates to Fastify's error handler.
 *
 * @param limiter  - An RpcRateLimiter instance (created via RpcRateLimiter.create).
 * @param options  - Optional `identify` callback.
 */
export function fastifyRateLimiter(
  limiter: RpcRateLimiter,
  options: FastifyRateLimiterOptions = {}
): (req: FastifyRequest, reply: FastifyReply) => Promise<FastifyReply | void> {
  const identify = options.identify ?? ((req: FastifyRequest) => req.ip);

  return async (req: FastifyRequest, reply: FastifyReply): Promise<FastifyReply | void> => {
    const identifier = identify(req);
    const result = await limiter.check(identifier);

    reply.header("X-RateLimit-Remaining", result.remaining);

    if (!result.allowed) {
      reply.header("X-RateLimit-Retry-After", result.retryAfter);
      return reply.code(429).send({
        error: "Too Many Requests",
        retryAfter: result.retryAfter,
      });
    }
  };
}
