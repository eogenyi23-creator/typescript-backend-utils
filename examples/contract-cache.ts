import { ContractCache } from 'soroban-ts-sdk';
import type { ArchivedEntryResult, CacheEntry, NotFoundResult } from 'soroban-ts-sdk';
import { rpc } from '@stellar/stellar-sdk';

const server = new rpc.Server('https://soroban-testnet.stellar.org');
const cache = new ContractCache({ maxSize: 500 });

const contractId = 'CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM';
const userAddress = 'GAAZI4TCR3TY5OJHCTJC2A4QSY6CJWJH5IAJTGKIN2ER7LBNVKOCCWN';

const balance = await cache.getOrFetch(
  { contractId, storageKey: `balance:${userAddress}` },
  async () => {
    const latestLedger = await server.getLatestLedger();
    return {
      value: { amount: 0 },
      liveUntilLedgerSeq: latestLedger.sequence + 100,
      durability: 'persistent' as const,
      fetchedAtLedger: latestLedger.sequence,
    };
  }
);

void balance;

// Direct cache read — the result is a union of public types:
// CacheEntry<T> | ArchivedEntryResult | NotFoundResult | undefined.
const cached = await cache.get<{ amount: number }>({
  contractId,
  storageKey: `balance:${userAddress}`,
});

// Compile-time check that the result is nameable via the public types only.
const typed: CacheEntry<{ amount: number }> | ArchivedEntryResult | NotFoundResult | undefined = cached;
void typed;

if (cached === undefined) {
  // Cache miss — nothing stored for this key.
} else if (cached.entryArchived) {
  // Persistent entry expired on-chain: a RestoreFootprintOperation is needed.
  console.log('archived; expired at ledger', cached.liveUntilLedgerSeq);
} else if ('notFound' in cached) {
  // Cached not-found marker (only when notFoundTtlSeconds > 0).
  console.log('key not found on-chain');
} else {
  console.log('live value', cached.value.amount, 'until ledger', cached.liveUntilLedgerSeq, cached.durability);
}
