import { ContractCache } from 'soroban-ts-sdk';

const cache = new ContractCache({
  onCacheEvent(event) {
    if (event.type === 'redis-error' || event.type === 'tracker-error') {
      console.warn('Contract cache dependency error', event.type, event.key, event.error);
      return;
    }
    console.debug('Contract cache event', event.type, event.key);
  },
});

void cache;
