import { RpcRateLimiter, fastifyRateLimiter } from 'soroban-ts-sdk';
import { Redis } from 'ioredis';

const redis = new Redis();
const limiter = RpcRateLimiter.create('soroban-rpc', redis, 'public');

// Use as a Fastify preHandler.
// Default identify uses request.ip (Fastify resolves this via its own trustProxy config).
const preHandler = fastifyRateLimiter(limiter);

// server.addHook('preHandler', preHandler);
void preHandler;

// With a custom identifier (e.g. authenticated user ID):
const preHandlerWithUser = fastifyRateLimiter(limiter, {
  identify: (req) => `user:${req.ip}`,
});

// server.get('/rpc', { preHandler: preHandlerWithUser }, async () => ({ ok: true }));
void preHandlerWithUser;
