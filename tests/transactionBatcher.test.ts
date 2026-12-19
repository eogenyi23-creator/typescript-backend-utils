/**
 * Tests for the Soroban transaction batcher.
 */

import { TransactionBatcher, TransactionBatcherConfig, TransactionTask } from "../src/transactionBatcher.js";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Simulates a Soroban sendTransaction response */
interface SorobanSendResult {
  hash: string;
  status: "PENDING" | "SUCCESS" | "FAILED";
}

function resolveAfter<T>(value: T, delayMs = 0): TransactionTask<T> {
  return () => new Promise<T>((resolve) => setTimeout(() => resolve(value), delayMs));
}

function failThenResolve<T>(value: T, failTimes: number, msg = "txInsufficientFee"): TransactionTask<T> {
  let calls = 0;
  return () => {
    calls++;
    if (calls <= failTimes) return Promise.reject(new Error(msg));
    return Promise.resolve(value);
  };
}

function alwaysReject(msg = "txBadSeq"): TransactionTask<never> {
  return () => Promise.reject(new Error(msg));
}

const defaultConfig: TransactionBatcherConfig = {
  maxConcurrency: 3,
  batchSize: 5,
  retryInterval: 10,
  maxRetries: 3,
  backoffMultiplier: 2,
  maxJitter: 5,
};

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("TransactionBatcher", () => {
  describe("basic execution", () => {
    it("submits all transactions and returns results in order", async () => {
      const batcher = new TransactionBatcher<SorobanSendResult>(defaultConfig);
      const txs = ["hash1", "hash2", "hash3"].map((hash) =>
        resolveAfter<SorobanSendResult>({ hash, status: "PENDING" })
      );
      const records = await batcher.run(txs);
      expect(records).toHaveLength(3);
      records.forEach((r, i) => {
        expect(r.status).toBe("fulfilled");
        expect(r.result?.hash).toBe(`hash${i + 1}`);
      });
    });

    it("handles a single transaction", async () => {
      const batcher = new TransactionBatcher<string>(defaultConfig);
      const records = await batcher.run([resolveAfter("txhash_abc")]);
      expect(records[0].status).toBe("fulfilled");
      expect(records[0].result).toBe("txhash_abc");
    });

    it("handles an empty transaction list", async () => {
      const batcher = new TransactionBatcher<string>(defaultConfig);
      expect(await batcher.run([])).toHaveLength(0);
    });
  });

  describe("retry on transient Soroban errors", () => {
    it("retries txInsufficientFee and eventually fulfills", async () => {
      const batcher = new TransactionBatcher<string>(defaultConfig);
      const task = failThenResolve("success", 2, "txInsufficientFee");
      const [record] = await batcher.run([task]);
      expect(record.status).toBe("fulfilled");
      expect(record.result).toBe("success");
      expect(record.attempts).toBe(3);
    }, 10_000);

    it("marks transactions as rejected after maxRetries exhausted", async () => {
      const batcher = new TransactionBatcher<string>({ ...defaultConfig, maxRetries: 2 });
      const [record] = await batcher.run([alwaysReject("txBadAuth")]);
      expect(record.status).toBe("rejected");
      expect(record.error?.message).toBe("txBadAuth");
      expect(record.attempts).toBe(3);
    }, 10_000);
  });

  describe("concurrency throttling", () => {
    it("respects maxConcurrency to avoid overwhelming the RPC node", async () => {
      let concurrent = 0;
      let maxObserved = 0;
      const MAX = 3;

      const batcher = new TransactionBatcher<void>({ maxConcurrency: MAX, batchSize: 10, retryInterval: 10 });
      const tasks: TransactionTask<void>[] = Array.from({ length: 10 }, () => async () => {
        concurrent++;
        maxObserved = Math.max(maxObserved, concurrent);
        await new Promise<void>((r) => setTimeout(r, 15));
        concurrent--;
      });

      await batcher.run(tasks);
      expect(maxObserved).toBeLessThanOrEqual(MAX);
    }, 15_000);

    it("processes all transactions even with low concurrency", async () => {
      const batcher = new TransactionBatcher<number>({ maxConcurrency: 2, batchSize: 10, retryInterval: 10 });
      const tasks = Array.from({ length: 8 }, (_, i) => resolveAfter(i));
      const records = await batcher.run(tasks);
      expect(records.every((r) => r.status === "fulfilled")).toBe(true);
    });
  });

  describe("AbortSignal integration", () => {
    it("cancels pending transactions when signal is aborted", async () => {
      const controller = new AbortController();
      const batcher = new TransactionBatcher<number>({ maxConcurrency: 1, batchSize: 10, retryInterval: 10 });
      let executed = 0;
      const tasks: TransactionTask<number>[] = Array.from({ length: 10 }, (_, i) => async () => {
        executed++;
        if (i === 1) controller.abort();
        await new Promise<void>((r) => setTimeout(r, 5));
        return i;
      });
      const records = await batcher.run(tasks, controller.signal);
      expect(executed).toBeLessThan(10);
      expect(records.some((r) => r.status === "rejected")).toBe(true);
    }, 10_000);
  });

  describe("mixed results", () => {
    it("handles mix of successful and permanently failing transactions", async () => {
      const batcher = new TransactionBatcher<string>({ ...defaultConfig, maxRetries: 1 });
      const tasks: TransactionTask<string>[] = [
        resolveAfter("tx1"),
        alwaysReject("txBadSeq"),
        resolveAfter("tx2"),
        alwaysReject("txBadSeq"),
        resolveAfter("tx3"),
      ];
      const records = await batcher.run(tasks);
      expect(records.filter((r) => r.status === "fulfilled")).toHaveLength(3);
      expect(records.filter((r) => r.status === "rejected")).toHaveLength(2);
    }, 15_000);
  });

  describe("status reporting", () => {
    it("returns arrays for pending, fulfilled, and rejected", () => {
      const batcher = new TransactionBatcher<number>(defaultConfig);
      const status = batcher.getStatus();
      expect(Array.isArray(status.pending)).toBe(true);
      expect(Array.isArray(status.fulfilled)).toBe(true);
      expect(Array.isArray(status.rejected)).toBe(true);
    });
  });

  describe("submitWithResults helper", () => {
    it("returns fulfilled and rejected in typed buckets", async () => {
      const batcher = new TransactionBatcher<string>({ ...defaultConfig, maxRetries: 0 });
      const tasks: TransactionTask<string>[] = [
        resolveAfter("ok-1"),
        alwaysReject("txBadSeq"),
        resolveAfter("ok-2"),
      ];
      const { fulfilled, rejected } = await batcher.submitWithResults(tasks);
      expect(fulfilled).toHaveLength(2);
      expect(rejected).toHaveLength(1);
      expect(fulfilled[0].result).toBe("ok-1");
      expect(rejected[0].error.message).toBe("txBadSeq");
    });

    it("forwards AbortSignal to run()", async () => {
      const controller = new AbortController();
      controller.abort();
      const batcher = new TransactionBatcher<string>({ maxConcurrency: 1, batchSize: 10, retryInterval: 10 });
      const tasks: TransactionTask<string>[] = [resolveAfter("x"), resolveAfter("y")];
      const { rejected } = await batcher.submitWithResults(tasks, controller.signal);
      // signal was already aborted — all tasks should be rejected
      expect(rejected.length).toBeGreaterThan(0);
    });
  });

  describe("error edge cases", () => {
    it("wraps non-Error rejections in an Error object", async () => {
      const batcher = new TransactionBatcher<string>({ maxConcurrency: 1, batchSize: 5, retryInterval: 10, maxRetries: 0 });
      const task: TransactionTask<string> = () => Promise.reject("plain string error");
      const [record] = await batcher.run([task]);
      expect(record.status).toBe("rejected");
      expect(record.error?.message).toBe("plain string error");
    });

    it("aborts mid-sleep when signal fires during backoff", async () => {
      const controller = new AbortController();
      const batcher = new TransactionBatcher<string>({
        maxConcurrency: 1,
        batchSize: 5,
        retryInterval: 500, // long backoff to ensure abort fires during sleep
        maxRetries: 3,
        maxJitter: 0,
      });
      let attempts = 0;
      const task: TransactionTask<string> = () => {
        attempts++;
        if (attempts === 1) {
          // Abort after first failure, during the sleep phase
          setTimeout(() => controller.abort(), 50);
        }
        return Promise.reject(new Error("txInsufficientFee"));
      };
      const [record] = await batcher.run([task], controller.signal);
      expect(record.status).toBe("rejected");
      expect(attempts).toBeLessThanOrEqual(2); // should not exhaust all retries
    }, 10_000);

    it("aborts before the first batch starts if signal is already aborted", async () => {
      const controller = new AbortController();
      controller.abort();
      const batcher = new TransactionBatcher<string>({ maxConcurrency: 3, batchSize: 2, retryInterval: 10 });
      const tasks: TransactionTask<string>[] = Array.from({ length: 6 }, () => resolveAfter("x"));
      const records = await batcher.run(tasks, controller.signal);
      expect(records.every((r) => r.status === "rejected")).toBe(true);
    });
  });

  describe("jitterMode", () => {
    // These tests spy on setTimeout to capture the delay argument passed by
    // sleep(), which is exactly what calcBackoff() returns.  Math.random is
    // mocked to a fixed value so the delay is deterministic.
    //
    // Config: retryInterval=100, backoffMultiplier=2, maxJitter=50, cap=30000
    //   attempt 0: exponential = min(30000, 100 * 2^0) = 100
    //   attempt 1: exponential = min(30000, 100 * 2^1) = 200
    //   attempt 5: exponential = min(30000, 100 * 2^5) = 3200
    //   attempt 9: exponential = min(30000, 100 * 2^9) = 30000  (cap hit)
    //
    // additive: delay = exponential + rand * maxJitter
    //   rand=0.5: attempt 0 → 100 + 0.5*50 = 125
    //             attempt 1 → 200 + 0.5*50 = 225
    //             attempt 5 → 3200 + 0.5*50 = 3225
    //   cap:      attempt 9 → 30000 + 0.5*50 = 30025  (cap on exponential only)
    //
    // full:     delay = rand * exponential  (maxJitter ignored)
    //   rand=0.5: attempt 0 → 0.5*100 = 50
    //             attempt 1 → 0.5*200 = 100
    //             attempt 5 → 0.5*3200 = 1600
    //   cap:      attempt 9 → 0.5*30000 = 15000

    const BASE       = 100;
    const MULTIPLIER = 2;
    const MAX_JITTER = 50;
    const RAND       = 0.5;

    function exponentialAt(attempt: number, cap = 30_000): number {
      return Math.min(cap, BASE * Math.pow(MULTIPLIER, attempt));
    }

    beforeEach(() => {
      jest.spyOn(Math, "random").mockReturnValue(RAND);
    });

    afterEach(() => {
      jest.restoreAllMocks();
    });

    it("additive mode: exact delay at attempts 0, 1, 5", async () => {
      const capturedDelays: number[] = [];
      const originalSetTimeout = global.setTimeout;
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const spy = jest.spyOn(global, "setTimeout").mockImplementation((fn: any, delay?: number) => {
        if ((delay ?? 0) > 0) capturedDelays.push(delay ?? 0);
        return originalSetTimeout(fn, delay);
      });

      const batcher = new TransactionBatcher<string>({
        maxConcurrency: 1,
        batchSize: 10,
        retryInterval: BASE,
        backoffMultiplier: MULTIPLIER,
        maxJitter: MAX_JITTER,
        maxRetries: 5,
        jitterMode: "additive",
      });

      let attempt = 0;
      const task: TransactionTask<string> = () => {
        if (attempt < 5) { attempt++; return Promise.reject(new Error("transient")); }
        attempt++;
        return Promise.resolve("ok");
      };

      await batcher.run([task]);
      spy.mockRestore();

      // delays captured: attempt 0→1→2→3→4 (5 retries, 5 sleeps)
      expect(capturedDelays).toHaveLength(5);
      expect(capturedDelays[0]).toBeCloseTo(exponentialAt(0) + RAND * MAX_JITTER, 5);
      expect(capturedDelays[1]).toBeCloseTo(exponentialAt(1) + RAND * MAX_JITTER, 5);
      expect(capturedDelays[4]).toBeCloseTo(exponentialAt(4) + RAND * MAX_JITTER, 5);
    }, 10_000);

    it("full mode: exact delay at attempts 0, 1, 5", async () => {
      const capturedDelays: number[] = [];
      const originalSetTimeout = global.setTimeout;
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const spy = jest.spyOn(global, "setTimeout").mockImplementation((fn: any, delay?: number) => {
        if ((delay ?? 0) > 0) capturedDelays.push(delay ?? 0);
        return originalSetTimeout(fn, delay);
      });

      const batcher = new TransactionBatcher<string>({
        maxConcurrency: 1,
        batchSize: 10,
        retryInterval: BASE,
        backoffMultiplier: MULTIPLIER,
        maxJitter: MAX_JITTER,
        maxRetries: 5,
        jitterMode: "full",
      });

      let attempt = 0;
      const task: TransactionTask<string> = () => {
        if (attempt < 5) { attempt++; return Promise.reject(new Error("transient")); }
        attempt++;
        return Promise.resolve("ok");
      };

      await batcher.run([task]);
      spy.mockRestore();

      expect(capturedDelays).toHaveLength(5);
      expect(capturedDelays[0]).toBeCloseTo(RAND * exponentialAt(0), 5);
      expect(capturedDelays[1]).toBeCloseTo(RAND * exponentialAt(1), 5);
      expect(capturedDelays[4]).toBeCloseTo(RAND * exponentialAt(4), 5);
    }, 10_000);

    it("additive mode: cap applies to the exponential component only", async () => {
      // Use a mock setTimeout that fires immediately and captures the delay,
      // so this test doesn't take 30 s of real wall time.
      const capturedDelays: number[] = [];
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      jest.spyOn(global, "setTimeout").mockImplementation((fn: any, delay?: number) => {
        if ((delay ?? 0) > 0) capturedDelays.push(delay ?? 0);
        fn();
        return 0 as unknown as NodeJS.Timeout;
      });

      const batcher = new TransactionBatcher<string>({
        maxConcurrency: 1,
        batchSize: 10,
        retryInterval: 20_000, // 20s base — well above the 30s cap after one doubling
        backoffMultiplier: 2,
        maxJitter: MAX_JITTER,
        maxRetries: 2,
        jitterMode: "additive",
      });

      // attempt 0: exponential = min(30000, 20000 * 2^0) = 20000; delay = 20000 + 0.5*50 = 20025
      // attempt 1: exponential = min(30000, 20000 * 2^1) = 30000 (capped); delay = 30000 + 0.5*50 = 30025
      let att = 0;
      const task: TransactionTask<string> = () => {
        if (att < 2) { att++; return Promise.reject(new Error("t")); }
        att++;
        return Promise.resolve("ok");
      };
      await batcher.run([task]);

      expect(capturedDelays).toHaveLength(2);
      expect(capturedDelays[0]).toBeCloseTo(20_000 + RAND * MAX_JITTER, 5);
      expect(capturedDelays[1]).toBeCloseTo(30_000 + RAND * MAX_JITTER, 5); // capped
    }, 10_000);

    it("full mode: cap applies (delay = rand * 30000 at high attempt)", async () => {
      const capturedDelays: number[] = [];
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      jest.spyOn(global, "setTimeout").mockImplementation((fn: any, delay?: number) => {
        if ((delay ?? 0) > 0) capturedDelays.push(delay ?? 0);
        fn();
        return 0 as unknown as NodeJS.Timeout;
      });

      const batcher = new TransactionBatcher<string>({
        maxConcurrency: 1,
        batchSize: 10,
        retryInterval: 20_000,
        backoffMultiplier: 2,
        maxJitter: MAX_JITTER,
        maxRetries: 2,
        jitterMode: "full",
      });

      // attempt 0: exponential = min(30000, 20000) = 20000; delay = RAND * 20000 = 10000
      // attempt 1: exponential = min(30000, 40000) = 30000 (capped); delay = RAND * 30000 = 15000
      let att = 0;
      const task: TransactionTask<string> = () => {
        if (att < 2) { att++; return Promise.reject(new Error("t")); }
        att++;
        return Promise.resolve("ok");
      };
      await batcher.run([task]);

      expect(capturedDelays).toHaveLength(2);
      expect(capturedDelays[0]).toBeCloseTo(RAND * 20_000, 5);
      expect(capturedDelays[1]).toBeCloseTo(RAND * 30_000, 5); // capped
    }, 10_000);

    it("default mode (no jitterMode) is additive and existing delay values unchanged", async () => {
      // This confirms the default matches the pre-existing additive behaviour
      const capturedDelays: number[] = [];
      const originalSetTimeout = global.setTimeout;
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const spy = jest.spyOn(global, "setTimeout").mockImplementation((fn: any, delay?: number) => {
        if ((delay ?? 0) > 0) capturedDelays.push(delay ?? 0);
        return originalSetTimeout(fn, delay);
      });

      const batcher = new TransactionBatcher<string>({
        maxConcurrency: 1,
        batchSize: 10,
        retryInterval: BASE,
        backoffMultiplier: MULTIPLIER,
        maxJitter: MAX_JITTER,
        maxRetries: 2,
        // no jitterMode — should default to "additive"
      });

      let att = 0;
      const task: TransactionTask<string> = () => {
        if (att < 2) { att++; return Promise.reject(new Error("t")); }
        att++;
        return Promise.resolve("ok");
      };
      await batcher.run([task]);
      spy.mockRestore();

      // attempt 0: 100 + 0.5*50 = 125; attempt 1: 200 + 0.5*50 = 225
      expect(capturedDelays[0]).toBeCloseTo(exponentialAt(0) + RAND * MAX_JITTER, 5);
      expect(capturedDelays[1]).toBeCloseTo(exponentialAt(1) + RAND * MAX_JITTER, 5);
    }, 10_000);
  });
});
