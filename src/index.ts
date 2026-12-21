/**
 * soroban-ts-sdk
 *
 * TypeScript utility SDK for Stellar and Soroban developers.
 *
 * @module soroban-ts-sdk
 */

// Contract state cache (ledger-sequence-aware LRU + Redis)
export {
  ContractCache,
  LRUCache,
  LedgerSequenceTracker,
  encodeContractKey,
  escapeRedisGlob,
  serializeCacheValue,
  deserializeCacheValue,
  type ContractCacheConfig,
  type ContractStateKey,
  type ContractDataDurability,
  type SorobanEntryResult,
  type ArchivedEntryResult,
  type CacheResult,
  type NotFoundResult,
  type CacheEntry,
  type CacheEvent,
} from "./contractCache.js";

// Stellar RPC / Horizon rate limiter
export {
  RpcRateLimiter,
  createRpcRateLimiter,
  validateTierName,
  computeBucketTtlSeconds,
  type RpcRateLimiterConfig,
  type RpcRateLimiterOptions,
  type RateLimitResult,
  type RpcRequest,
  type RpcResponse,
  type NextFunction,
} from "./rpcRateLimiter.js";

// Rate limiter framework adapters
export {
  honoRateLimiter,
  type HonoContext,
  type HonoResponse,
  type HonoNext,
  type HonoRateLimiterOptions,
} from "./adapters/hono.js";

export {
  fastifyRateLimiter,
  type FastifyRequest,
  type FastifyReply,
  type FastifyRateLimiterOptions,
} from "./adapters/fastify.js";

// Horizon event handler Express adapter
export {
  expressHorizonHandler,
  type ExpressRequest,
  type ExpressResponse,
  type ExpressNext,
} from "./adapters/express.js";

// Soroban transaction batcher
export {
  TransactionBatcher,
  classifySendTransactionResponse,
  type TransactionBatcherConfig,
  type TransactionRecord,
  type TransactionStatus,
  type TransactionTask,
  type BatcherStatus,
  type SubmitResults,
} from "./transactionBatcher.js";

// Horizon event handler
export {
  HorizonEventHandler,
  HorizonIdempotencyStore,
  RedisIdempotencyStore,
  HorizonEventQueue,
  createHorizonEventHandler,
  computeHorizonSignature,
  verifyHorizonSignature,
  validateHorizonPayload,
  type IdempotencyStore,
  type HorizonIdempotencyStoreOptions,
  type HorizonEventPayload,
  type HorizonEventHandlerConfig,
  type HorizonEventRequest,
  type HorizonEventResponse,
  type HorizonEventResult,
  type StellarEventType,
} from "./horizonEventHandler.js";

// Soroban WASM upload pipeline
export {
  WasmPipeline,
  processWasm,
  validateWasmPath,
  verifyWasmChunkIntegrity,
  parseWasmSections,
  type WasmPipelineConfig,
  type WasmManifest,
  type WasmChunkRecord,
  type WasmSectionParseResult,
} from "./wasmPipeline.js";
