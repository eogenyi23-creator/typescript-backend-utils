/**
 * Soroban Transaction Batcher
 *
 * Submits multiple Soroban transactions concurrently with configurable
 * batch sizes, concurrency limits, exponential backoff retry, and
 * AbortSignal support.
 *
 * Stellar context:
 * - Soroban transactions must be submitted individually (no batch endpoint).
 * - Network congestion and surge pricing mean transactions can fail
 *   transiently (status: FAILED, error: txInsufficientFee).
 * - `server.sendTransaction()` does not throw on network refusals — it resolves
 *   with a status field (PENDING, TRY_AGAIN_LATER, ERROR, DUPLICATE). Use the
 *   `evaluate` callback to classify resolved values, and `shouldRetry` to
 *   control which thrown errors trigger a retry.
 * - This batcher handles the concurrency and retry plumbing so you can
 *   focus on building your transaction envelopes.
 *
 * Features:
 * - Generic over the submission result type T
 * - Configurable maxConcurrency, batchSize, maxRetries, backoff
 * - Exponential backoff with additive jitter (thundering-herd prevention);
 *   the retry delay — jitter included — never exceeds 30 s
 * - AbortSignal support for cancellation
 * - Per-task status tracking (pending / fulfilled / rejected)
 * - Scheduling modes: `"batch"` (default) drains each `batchSize` group
 *   before starting the next; `"pool"` keeps up to `maxConcurrency` tasks
 *   running at all times, starting the next task as soon as any slot frees
 *   (`batchSize` is ignored)
 * - `shouldRetry(error, attempt)` callback to classify thrown errors
 * - `evaluate(result)` callback to classify resolved values
 * - `classifySendTransactionResponse` helper for Soroban sendTransaction responses
 * - `submitWithResults()` helper for typed split of fulfilled vs rejected
 * - Memory management: completed records flushed after run()
 */

export interface TransactionBatcherConfig<T = unknown> {
  /** Maximum number of transactions submitting concurrently */
  maxConcurrency: number;
  /** Number of transactions per dispatch batch */
  batchSize: number;
  /** Base retry interval in milliseconds */
  retryInterval: number;
  /** Maximum number of retry attempts per transaction (default: 3) */
  maxRetries?: number;
  /** Exponential backoff multiplier (default: 2) */
  backoffMultiplier?: number;
  /** Maximum random jitter added to backoff in ms (default: 200) */
  maxJitter?: number;
  /**
   * Jitter strategy for exponential backoff (default: "additive").
   * - `"additive"` — Math.min(cap, exponential + Math.random() * maxJitter)
   * - `"full"`     — Math.min(cap, Math.random() * exponential) (maxJitter unused)
   *
   * In both modes the 30 s cap is applied after jitter, so the total delay
   * never exceeds 30,000 ms.
   */
  jitterMode?: "additive" | "full";
  /**
   * Scheduling mode (default: `"batch"`).
   * - `"batch"` — processes tasks in groups of `batchSize`, waiting for all in
   *   a group to settle before starting the next. `maxConcurrency` limits
   *   parallel tasks within each group.
   * - `"pool"` — keeps up to `maxConcurrency` tasks running at all times,
   *   starting the next task as soon as any slot frees. `batchSize` is ignored.
   *   Use this when task durations are uneven and you cannot afford idle slots.
   */
  mode?: "batch" | "pool";
  /**
   * Called after a task throws an error. Return `true` to retry (default),
   * `false` to reject immediately without consuming further attempts.
   */
  shouldRetry?: (error: Error, attempt: number) => boolean;
  /**
   * Called after a task resolves with a value. Return:
   * - `"success"` — mark the record fulfilled (default).
   * - `"retry"`   — treat the resolved value as a transient failure and retry
   *                 using the same backoff path as a thrown error.
   * - `"fail"`    — mark the record rejected immediately with an Error whose
   *                 `cause` is the resolved value.
   */
  evaluate?: (result: T) => "success" | "retry" | "fail";
}

export type TransactionStatus = "pending" | "fulfilled" | "rejected";

export interface TransactionRecord<T> {
  id: string;
  status: TransactionStatus;
  result?: T;
  error?: Error;
  attempts: number;
}

export interface BatcherStatus<T> {
  pending: TransactionRecord<T>[];
  fulfilled: TransactionRecord<T>[];
  rejected: TransactionRecord<T>[];
}

/**
 * The typed return value of `submitWithResults()`.
 * Splits the flat run() output into guaranteed-fulfilled and guaranteed-rejected buckets.
 */
export interface SubmitResults<T> {
  /** Records that completed successfully */
  fulfilled: Array<TransactionRecord<T> & { status: "fulfilled"; result: T }>;
  /** Records that were rejected after all retries */
  rejected: Array<TransactionRecord<T> & { status: "rejected"; error: Error }>;
}

/** A unit of work: an async function that submits one transaction */
export type TransactionTask<T> = () => Promise<T>;

// ---------------------------------------------------------------------------
// Config validation
// ---------------------------------------------------------------------------

/**
 * Throws a TypeError naming the offending field if any config value is out of range.
 *
 * Rules:
 * - `batchSize`:        integer ≥ 1
 * - `maxConcurrency`:   integer ≥ 1
 * - `retryInterval`:    finite number ≥ 0
 * - `maxRetries`:       integer ≥ 0
 * - `backoffMultiplier`: finite number ≥ 1
 * - `maxJitter`:        finite number ≥ 0
 * - `mode`:             "batch" or "pool" (validated after the numeric rules)
 */
function validateConfig(
  config: Required<
    Omit<TransactionBatcherConfig, "shouldRetry" | "evaluate" | "jitterMode" | "mode">
  >
): void {
  function requireFiniteGte(field: string, value: number, min: number): void {
    if (!Number.isFinite(value) || value < min) {
      throw new TypeError(
        `TransactionBatcherConfig.${field} must be a finite number >= ${min}, got ${value}`
      );
    }
  }
  function requireIntGte(field: string, value: number, min: number): void {
    if (!Number.isInteger(value) || value < min) {
      throw new TypeError(
        `TransactionBatcherConfig.${field} must be an integer >= ${min}, got ${value}`
      );
    }
  }

  requireIntGte("batchSize", config.batchSize, 1);
  requireIntGte("maxConcurrency", config.maxConcurrency, 1);
  requireFiniteGte("retryInterval", config.retryInterval, 0);
  requireIntGte("maxRetries", config.maxRetries, 0);
  requireFiniteGte("backoffMultiplier", config.backoffMultiplier, 1);
  requireFiniteGte("maxJitter", config.maxJitter, 0);
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * Calculates exponential backoff with configurable jitter.
 *
 * - `"additive"` (default): Math.min(cap, exponential + Math.random() * maxJitter)
 * - `"full"`: Math.min(cap, Math.random() * exponential) (thundering-herd prevention;
 *   maxJitter is not used in this mode)
 *
 * The cap is applied after jitter so the total delay never exceeds `cap`.
 */
function calcBackoff(
  attempt: number,
  baseMs: number,
  multiplier: number,
  maxJitter: number,
  jitterMode: "additive" | "full" = "additive",
  cap = 30_000
): number {
  const exponential = baseMs * Math.pow(multiplier, attempt);
  if (jitterMode === "full") {
    return Math.min(cap, Math.random() * exponential);
  }
  return Math.min(cap, exponential + Math.random() * maxJitter);
}

/** Promise-based sleep that respects AbortSignal */
function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException("Aborted", "AbortError"));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    function onAbort() {
      clearTimeout(timer);
      reject(new DOMException("Aborted", "AbortError"));
    }
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

// ---------------------------------------------------------------------------
// TransactionBatcher
// ---------------------------------------------------------------------------

/**
 * Batches and submits Soroban transactions with configurable concurrency,
 * exponential backoff retry, and abort signal support.
 *
 * @example
 * const batcher = new TransactionBatcher({ maxConcurrency: 5, batchSize: 10, retryInterval: 1000 });
 *
 * // Run and get all results:
 * const records = await batcher.run(txEnvelopes.map(xdr => () => server.sendTransaction(xdr)));
 *
 * // Or use the typed split helper:
 * const { fulfilled, rejected } = await batcher.submitWithResults(tasks);
 * console.log(`${fulfilled.length} succeeded, ${rejected.length} failed`);
 */
export class TransactionBatcher<T> {
  private readonly config: Required<
    Omit<TransactionBatcherConfig<T>, "shouldRetry" | "evaluate">
  > & {
    shouldRetry: (error: Error, attempt: number) => boolean;
    evaluate: (result: T) => "success" | "retry" | "fail";
    jitterMode: "additive" | "full";
    mode: "batch" | "pool";
  };
  private liveRecords: Map<string, TransactionRecord<T>> = new Map();
  /** Instance-level counter to generate unique task IDs without global state */
  private idCounter = 0;

  constructor(config: TransactionBatcherConfig<T>) {
    this.config = {
      maxRetries: 3,
      backoffMultiplier: 2,
      maxJitter: 200,
      jitterMode: "additive",
      mode: "batch",
      shouldRetry: () => true,
      evaluate: () => "success",
      ...config,
    };
    const {
      shouldRetry: _sr,
      evaluate: _ev,
      jitterMode: _jm,
      mode: _mode,
      ...validatable
    } = this.config;
    validateConfig(validatable);
    if (this.config.mode !== "batch" && this.config.mode !== "pool") {
      throw new TypeError(
        `TransactionBatcherConfig.mode must be "batch" or "pool", got ${String(this.config.mode)}`
      );
    }
  }

  private nextId(): string {
    return `tx-${++this.idCounter}-${Date.now()}`;
  }

  /**
   * Submits an array of transaction tasks.
   *
   * @param tasks   - Array of async functions, each submitting one transaction
   * @param signal  - Optional AbortSignal to cancel pending submissions
   * @returns       - Settled records in input order
   */
  async run(tasks: TransactionTask<T>[], signal?: AbortSignal): Promise<TransactionRecord<T>[]> {
    if (tasks.length === 0) return [];

    const ids: string[] = tasks.map(() => {
      const id = this.nextId();
      this.liveRecords.set(id, { id, status: "pending", attempts: 0 });
      return id;
    });

    const taskPairs = tasks.map((task, i) => ({ task, id: ids[i] }));

    if (this.config.mode === "pool") {
      await this._executePool(taskPairs, signal);
    } else {
      for (let batchStart = 0; batchStart < taskPairs.length; batchStart += this.config.batchSize) {
        if (signal?.aborted) {
          for (let j = batchStart; j < taskPairs.length; j++) {
            const rec = this.liveRecords.get(taskPairs[j].id);
            if (rec?.status === "pending") {
              rec.status = "rejected";
              rec.error = new DOMException("Aborted", "AbortError");
            }
          }
          break;
        }
        const batch = taskPairs.slice(batchStart, batchStart + this.config.batchSize);
        await this._executeBatch(batch, signal);
      }
    }

    const results = ids.map((id) => {
      const rec = this.liveRecords.get(id);
      if (!rec) {
        const fallback: TransactionRecord<T> = {
          id,
          status: "rejected",
          attempts: 0,
          error: new Error("Unknown task"),
        };
        return fallback;
      }
      return { ...rec };
    });

    // Flush terminal records to free memory
    for (const id of ids) {
      const rec = this.liveRecords.get(id);
      if (rec?.status !== "pending") this.liveRecords.delete(id);
    }

    return results;
  }

  /**
   * Convenience wrapper around `run()` that returns a typed split of
   * fulfilled and rejected records instead of a mixed flat array.
   *
   * @param tasks   - Array of async functions, each submitting one transaction
   * @param signal  - Optional AbortSignal to cancel pending submissions
   * @returns       - `{ fulfilled, rejected }` with narrow types on each record
   *
   * @example
   * const { fulfilled, rejected } = await batcher.submitWithResults(tasks);
   * for (const r of fulfilled) console.log('hash:', r.result.hash);
   * for (const r of rejected)  console.error('error:', r.error.message);
   */
  async submitWithResults(
    tasks: TransactionTask<T>[],
    signal?: AbortSignal
  ): Promise<SubmitResults<T>> {
    const records = await this.run(tasks, signal);

    const fulfilled: SubmitResults<T>["fulfilled"] = [];
    const rejected: SubmitResults<T>["rejected"] = [];

    for (const record of records) {
      if (record.status === "fulfilled") {
        fulfilled.push(record as TransactionRecord<T> & { status: "fulfilled"; result: T });
      } else if (record.status === "rejected") {
        rejected.push(record as TransactionRecord<T> & { status: "rejected"; error: Error });
      }
    }

    return { fulfilled, rejected };
  }

  private async _executePool(
    taskPairs: { task: TransactionTask<T>; id: string }[],
    signal?: AbortSignal
  ): Promise<void> {
    const executing = new Set<Promise<void>>();

    for (const { task, id } of taskPairs) {
      if (signal?.aborted) {
        const rec = this.liveRecords.get(id);
        if (rec?.status === "pending") {
          rec.status = "rejected";
          rec.error = new DOMException("Aborted", "AbortError");
        }
        continue;
      }

      const p = this._executeTask(task, id, signal).finally(() => executing.delete(p));
      executing.add(p);
      if (executing.size >= this.config.maxConcurrency) {
        await Promise.race(executing);
      }
    }

    await Promise.allSettled(executing);
  }

  private async _executeBatch(
    batch: { task: TransactionTask<T>; id: string }[],
    signal?: AbortSignal
  ): Promise<void> {
    const executing = new Set<Promise<void>>();

    for (const { task, id } of batch) {
      if (signal?.aborted) {
        const rec = this.liveRecords.get(id);
        if (rec?.status === "pending") {
          rec.status = "rejected";
          rec.error = new DOMException("Aborted", "AbortError");
        }
        continue;
      }

      const p = this._executeTask(task, id, signal).finally(() => executing.delete(p));
      executing.add(p);
      if (executing.size >= this.config.maxConcurrency) {
        await Promise.race(executing);
      }
    }

    await Promise.allSettled(executing);
  }

  private async _executeTask(
    task: TransactionTask<T>,
    id: string,
    signal?: AbortSignal
  ): Promise<void> {
    const record = this.liveRecords.get(id);
    if (!record) return;

    const {
      maxRetries,
      retryInterval,
      backoffMultiplier,
      maxJitter,
      jitterMode,
      shouldRetry,
      evaluate,
    } = this.config;

    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      if (signal?.aborted) {
        record.status = "rejected";
        record.error = new DOMException("Aborted", "AbortError");
        return;
      }

      try {
        record.attempts++;
        const result = await task();

        // Let the caller classify the resolved value.
        const verdict = evaluate(result);
        if (verdict === "success") {
          record.result = result;
          record.status = "fulfilled";
          return;
        }
        if (verdict === "fail") {
          record.status = "rejected";
          record.error = Object.assign(new Error("Task evaluate() returned 'fail'"), {
            cause: result,
          });
          return;
        }
        // verdict === "retry": fall through to backoff logic below
        const retryErr = Object.assign(new Error("Task evaluate() returned 'retry'"), {
          cause: result,
        });
        if (attempt === maxRetries) {
          record.status = "rejected";
          record.error = retryErr;
          return;
        }
        const backoffMs = calcBackoff(attempt, retryInterval, backoffMultiplier, maxJitter);
        try {
          await sleep(backoffMs, signal);
        } catch {
          record.status = "rejected";
          record.error = new DOMException("Aborted", "AbortError");
          return;
        }
      } catch (err) {
        const error = err instanceof Error ? err : new Error(String(err));
        if (!shouldRetry(error, attempt) || attempt === maxRetries) {
          record.status = "rejected";
          record.error = error;
          return;
        }
        const backoffMs = calcBackoff(
          attempt,
          retryInterval,
          backoffMultiplier,
          maxJitter,
          jitterMode
        );
        try {
          await sleep(backoffMs, signal);
        } catch {
          record.status = "rejected";
          record.error = new DOMException("Aborted", "AbortError");
          return;
        }
      }
    }
  }

  /** Real-time snapshot of all currently tracked live transaction statuses. */
  getStatus(): BatcherStatus<T> {
    const pending: TransactionRecord<T>[] = [];
    const fulfilled: TransactionRecord<T>[] = [];
    const rejected: TransactionRecord<T>[] = [];

    for (const record of this.liveRecords.values()) {
      const copy = { ...record };
      if (record.status === "pending") pending.push(copy);
      else if (record.status === "fulfilled") fulfilled.push(copy);
      else rejected.push(copy);
    }

    return { pending, fulfilled, rejected };
  }

  get size(): number {
    return this.liveRecords.size;
  }
}

// ---------------------------------------------------------------------------
// classifySendTransactionResponse
// ---------------------------------------------------------------------------

/**
 * Ready-made `evaluate` callback for Soroban `server.sendTransaction()` responses.
 *
 * Maps the `status` field of the response using plain string comparison — this
 * module does not import the Stellar SDK so any object with a `status` string
 * field works:
 *
 * | status             | verdict   |
 * | ------------------ | --------- |
 * | `"PENDING"`        | `success` |
 * | `"DUPLICATE"`      | `success` |
 * | `"TRY_AGAIN_LATER"`| `retry`   |
 * | `"ERROR"`          | `fail`    |
 * | anything else      | `fail`    |
 *
 * @example
 * const batcher = new TransactionBatcher<rpc.Api.SendTransactionResponse>({
 *   maxConcurrency: 5,
 *   batchSize: 10,
 *   retryInterval: 1000,
 *   evaluate: classifySendTransactionResponse,
 * });
 */
export function classifySendTransactionResponse(response: {
  status: string;
}): "success" | "retry" | "fail" {
  switch (response.status) {
    case "PENDING":
    case "DUPLICATE":
      return "success";
    case "TRY_AGAIN_LATER":
      return "retry";
    default:
      return "fail";
  }
}
