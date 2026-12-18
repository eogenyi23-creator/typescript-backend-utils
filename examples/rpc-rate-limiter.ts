import { RpcRateLimiter } from 'soroban-ts-sdk';
import { Redis } from 'ioredis';

const redis = new Redis();
const limiter = RpcRateLimiter.create('soroban-rpc', redis, 'public', {
  maxTokens: 100,
  refillRate: 100 / 60,
  windowSeconds: 60,
});

// app.use('/rpc', limiter.middleware());
void limiter;

// Non-Express usage: job queues, gRPC handlers, WebSocket gates.
// check() shares the same bucket as middleware() for the same identifier.
async function handleJobQueueMessage(userId: string): Promise<void> {
  const result = await limiter.check(userId);
  if (!result.allowed) {
    console.warn(`Rate limited — retry in ${result.retryAfter}s`);
    return;
  }
  console.log(`Allowed — ${result.remaining} tokens remaining`);
}

void handleJobQueueMessage('user-abc');
