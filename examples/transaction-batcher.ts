import { TransactionBatcher, classifySendTransactionResponse } from 'soroban-ts-sdk';
import type { rpc } from '@stellar/stellar-sdk';

const batcher = new TransactionBatcher<rpc.Api.SendTransactionResponse>({
  maxConcurrency: 5,
  batchSize: 10,
  retryInterval: 1000,
  maxRetries: 3,
  // Classify resolved sendTransaction responses: PENDING/DUPLICATE → success,
  // TRY_AGAIN_LATER → retry (follows the same backoff as a thrown error),
  // ERROR → fail (rejects immediately with the response in error.cause).
  evaluate: classifySendTransactionResponse,
  // Only retry fee errors; reject auth errors immediately.
  shouldRetry: (error, _attempt) => error.message.includes("txInsufficientFee"),
});

// Tasks that share one source account must not run concurrently: their
// sequence numbers collide and the network rejects the extras with txBAD_SEQ.
// Serialise such tasks with maxConcurrency: 1, or spread them across funded
// channel accounts — see docs/sequence-numbers.md and
// examples/transaction-batcher-channel-accounts.ts.

// Each task is a zero-argument async function that submits one transaction.
const tasks: Array<() => Promise<rpc.Api.SendTransactionResponse>> = [];

const { fulfilled, rejected } = await batcher.submitWithResults(tasks);

fulfilled.forEach((r) => {
  console.log('hash:', r.result.hash);
});
rejected.forEach((r) => {
  console.error('failed:', r.error.message);
});
