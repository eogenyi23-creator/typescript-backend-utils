import { TransactionBatcher } from 'soroban-ts-sdk';

interface ChannelAccount {
  publicKey: string;
  secretKey: string;
}

// Stand-in build function — no real network call.
async function buildTransaction(channelAccount: ChannelAccount, payload: string): Promise<string> {
  return Promise.resolve(`signed-tx:${channelAccount.publicKey}:${payload}`);
}

// Stand-in submit function — no real network call.
async function submitTransaction(_signedTx: string): Promise<{ status: string; hash: string }> {
  return Promise.resolve({ status: "PENDING", hash: "abc123" });
}

const channels: ChannelAccount[] = [
  { publicKey: 'GABC111', secretKey: 'SABC111' },
  { publicKey: 'GDEF222', secretKey: 'SDEF222' },
  { publicKey: 'GHIJ333', secretKey: 'SHIJ333' },
];

const payloads: string[] = [
  'payload-0',
  'payload-1',
  'payload-2',
  'payload-3',
  'payload-4',
];

const batcher = new TransactionBatcher<{ status: string; hash: string }>({
  maxConcurrency: channels.length,
  batchSize: channels.length,
  retryInterval: 1000,
});

const tasks = payloads.map((payload, i) => {
  const channel = channels[i % channels.length];
  return async () => {
    const signedTx = await buildTransaction(channel, payload);
    return submitTransaction(signedTx);
  };
});

const { fulfilled, rejected } = await batcher.submitWithResults(tasks);

console.log('fulfilled:', fulfilled.length);
console.log('rejected:', rejected.length);
