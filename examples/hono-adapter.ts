import { RpcRateLimiter, honoRateLimiter } from 'soroban-ts-sdk';
import { Redis } from 'ioredis';

const redis = new Redis();
const limiter = RpcRateLimiter.create('soroban-rpc', redis, 'public');

// Mount as Hono middleware.
// `identify` is required — the client address varies by runtime (Node, Bun, Workers).
const middleware = honoRateLimiter(limiter, {
  identify: (c) => {
    // Cast to any since we have no Hono type dependency.
    // In practice: (c as HonoContext).req.header('x-forwarded-for') ?? c.env?.cf?.ip ?? 'unknown'
    return (c as unknown as { req: { header: (n: string) => string | undefined } }).req.header('x-forwarded-for') ?? 'unknown';
  },
});

// app.use('/rpc/*', middleware);
void middleware;
