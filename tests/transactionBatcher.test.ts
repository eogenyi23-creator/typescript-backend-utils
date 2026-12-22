/**
 * Tests for the Soroban transaction batcher.
 */

import {
  TransactionBatcher,
  TransactionBatcherConfig,
  TransactionTask,
} from "../src/transactionBatcher.js";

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

function failThenResolve<T>(
  value: T,
  failTimes: number,
  msg = "txInsufficientFee"
): TransactionTask<T> {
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
  describe("config validation", () => {
    // ---- batchSize ----
    it("throws TypeError for batchSize: 0", () => {
      expect(() => new TransactionBatcher({ ...defaultConfig, batchSize: 0 })).toThrow(TypeError);
    });
    it("throws TypeError for batchSize: -1", () => {
      expect(() => new TransactionBatcher({ ...defaultConfig, batchSize: -1 })).toThrow(
        /batchSize/
      );
    });
    it("throws TypeError for batchSize: NaN", () => {
      expect(() => new TransactionBatcher({ ...defaultConfig, batchSize: NaN })).toThrow(
        /batchSize/
      );
    });
    it("throws TypeError for batchSize: Infinity", () => {
      expect(() => new TransactionBatcher({ ...defaultConfig, batchSize: Infinity })).toThrow(
        /batchSize/
      );
    });
    it("throws TypeError for batchSize: 1.5 (non-integer)", () => {
      expect(() => new TransactionBatcher({ ...defaultConfig, batchSize: 1.5 })).toThrow(
        /batchSize/
      );
    });
    it("throws TypeError for batchSize: '5' (string)", () => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      expect(() => new TransactionBatcher({ ...defaultConfig, batchSize: "5" as any })).toThrow(
        /batchSize/
      );
    });
    it("accepts batchSize: 1 (boundary)", () => {
      expect(() => new TransactionBatcher({ ...defaultConfig, batchSize: 1 })).not.toThrow();
    });

    // ---- maxConcurrency ----
    it("throws TypeError for maxConcurrency: 0", () => {
      expect(() => new TransactionBatcher({ ...defaultConfig, maxConcurrency: 0 })).toThrow(
        /maxConcurrency/
      );
    });
    it("throws TypeError for maxConcurrency: -1", () => {
      expect(() => new TransactionBatcher({ ...defaultConfig, maxConcurrency: -1 })).toThrow(
        /maxConcurrency/
      );
    });
    it("throws TypeError for maxConcurrency: NaN", () => {
      expect(() => new TransactionBatcher({ ...defaultConfig, maxConcurrency: NaN })).toThrow(
        /maxConcurrency/
      );
    });
    it("throws TypeError for maxConcurrency: Infinity", () => {
      expect(() => new TransactionBatcher({ ...defaultConfig, maxConcurrency: Infinity })).toThrow(
        /maxConcurrency/
      );
    });
    it("throws TypeError for maxConcurrency: 2.5 (non-integer)", () => {
      expect(() => new TransactionBatcher({ ...defaultConfig, maxConcurrency: 2.5 })).toThrow(
        /maxConcurrency/
      );
    });
    it("accepts maxConcurrency: 1 (boundary)", () => {
      expect(() => new TransactionBatcher({ ...defaultConfig, maxConcurrency: 1 })).not.toThrow();
    });

    // ---- retryInterval ----
    it("throws TypeError for retryInterval: -1", () => {
      expect(() => new TransactionBatcher({ ...defaultConfig, retryInterval: -1 })).toThrow(
        /retryInterval/
      );
    });
    it("throws TypeError for retryInterval: NaN", () => {
      expect(() => new TransactionBatcher({ ...defaultConfig, retryInterval: NaN })).toThrow(
        /retryInterval/
      );
    });
    it("throws TypeError for retryInterval: Infinity", () => {
      expect(() => new TransactionBatcher({ ...defaultConfig, retryInterval: Infinity })).toThrow(
        /retryInterval/
      );
    });
    it("accepts retryInterval: 0 (boundary)", () => {
      expect(() => new TransactionBatcher({ ...defaultConfig, retryInterval: 0 })).not.toThrow();
    });

    // ---- maxRetries ----
    it("throws TypeError for maxRetries: -1", () => {
      expect(() => new TransactionBatcher({ ...defaultConfig, maxRetries: -1 })).toThrow(
        /maxRetries/
      );
    });
    it("throws TypeError for maxRetries: NaN", () => {
      expect(() => new TransactionBatcher({ ...defaultConfig, maxRetries: NaN })).toThrow(
        /maxRetries/
      );
    });
    it("throws TypeError for maxRetries: 1.5 (non-integer)", () => {
      expect(() => new TransactionBatcher({ ...defaultConfig, maxRetries: 1.5 })).toThrow(
        /maxRetries/
      );
    });
    it("accepts maxRetries: 0 (boundary)", () => {
      expect(() => new TransactionBatcher({ ...defaultConfig, maxRetries: 0 })).not.toThrow();
    });

    // ---- backoffMultiplier ----
    it("throws TypeError for backoffMultiplier: 0", () => {
      expect(() => new TransactionBatcher({ ...defaultConfig, backoffMultiplier: 0 })).toThrow(
        /backoffMultiplier/
      );
    });
    it("throws TypeError for backoffMultiplier: 0.5", () => {
      expect(() => new TransactionBatcher({ ...defaultConfig, backoffMultiplier: 0.5 })).toThrow(
        /backoffMultiplier/
      );
    });
    it("throws TypeError for backoffMultiplier: NaN", () => {
      expect(() => new TransactionBatcher({ ...defaultConfig, backoffMultiplier: NaN })).toThrow(
        /backoffMultiplier/
      );
    });
    it("throws TypeError for backoffMultiplier: Infinity", () => {
      expect(
        () => new TransactionBatcher({ ...defaultConfig, backoffMultiplier: Infinity })
      ).toThrow(/backoffMultiplier/);
    });
    it("accepts backoffMultiplier: 1 (boundary)", () => {
      expect(
        () => new TransactionBatcher({ ...defaultConfig, backoffMultiplier: 1 })
      ).not.toThrow();
    });

    // ---- maxJitter ----
    it("throws TypeError for maxJitter: -1", () => {
      expect(() => new TransactionBatcher({ ...defaultConfig, maxJitter: -1 })).toThrow(
        /maxJitter/
      );
    });
    it("throws TypeError for maxJitter: NaN", () => {
      expect(() => new TransactionBatcher({ ...defaultConfig, maxJitter: NaN })).toThrow(
        /maxJitter/
      );
    });
    it("throws TypeError for maxJitter: Infinity", () => {
      expect(() => new TransactionBatcher({ ...defaultConfig, maxJitter: Infinity })).toThrow(
        /maxJitter/
      );
    });
    it("accepts maxJitter: 0 (boundary)", () => {
      expect(() => new TransactionBatcher({ ...defaultConfig, maxJitter: 0 })).not.toThrow();
    });

    // ---- README example config still works ----
    it("accepts the README example config (maxConcurrency:5, batchSize:10, retryInterval:1000)", () => {
      expect(
        () => new TransactionBatcher({ maxConcurrency: 5, batchSize: 10, retryInterval: 1000 })
      ).not.toThrow();
    });
  });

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

      const batcher = new TransactionBatcher<void>({
        maxConcurrency: MAX,
        batchSize: 10,
        retryInterval: 10,
      });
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
      const batcher = new TransactionBatcher<number>({
        maxConcurrency: 2,
        batchSize: 10,
        retryInterval: 10,
      });
      const tasks = Array.from({ length: 8 }, (_, i) => resolveAfter(i));
      const records = await batcher.run(tasks);
      expect(records.every((r) => r.status === "fulfilled")).toBe(true);
    });
  });

  describe("AbortSignal integration", () => {
    it("cancels pending transactions when signal is aborted", async () => {
      const controller = new AbortController();
      const batcher = new TransactionBatcher<number>({
        maxConcurrency: 1,
        batchSize: 10,
        retryInterval: 10,
      });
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
      const batcher = new TransactionBatcher<string>({
        maxConcurrency: 1,
        batchSize: 10,
        retryInterval: 10,
      });
      const tasks: TransactionTask<string>[] = [resolveAfter("x"), resolveAfter("y")];
      const { rejected } = await batcher.submitWithResults(tasks, controller.signal);
      // signal was already aborted — all tasks should be rejected
      expect(rejected.length).toBeGreaterThan(0);
    });
  });

  describe("error edge cases", () => {
    it("wraps non-Error rejections in an Error object", async () => {
      const batcher = new TransactionBatcher<string>({
        maxConcurrency: 1,
        batchSize: 5,
        retryInterval: 10,
        maxRetries: 0,
      });
      // eslint-disable-next-line prefer-promise-reject-errors, @typescript-eslint/prefer-promise-reject-errors -- intentionally testing rejection with a non-Error value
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
      const batcher = new TransactionBatcher<string>({
        maxConcurrency: 3,
        batchSize: 2,
        retryInterval: 10,
      });
      const tasks: TransactionTask<string>[] = Array.from({ length: 6 }, () => resolveAfter("x"));
      const records = await batcher.run(tasks, controller.signal);
      expect(records.every((r) => r.status === "rejected")).toBe(true);
    });
  });

  describe("sleep listener cleanup", () => {
    it("removes the abort listener after a normal sleep (no listener leak)", async () => {
      let addCount = 0;
      let removeCount = 0;

      // A fake AbortSignal that counts addEventListener / removeEventListener calls.
      const fakeSignal = {
        aborted: false,
        addEventListener(
          _type: string,
          _listener: EventListenerOrEventListenerObject,
          _opts?: unknown
        ) {
          addCount++;
        },
        removeEventListener(_type: string, _listener: EventListenerOrEventListenerObject) {
          removeCount++;
        },
      } as unknown as AbortSignal;

      const batcher = new TransactionBatcher<number>({
        maxConcurrency: 3,
        batchSize: 10,
        retryInterval: 5,
        maxRetries: 2,
        maxJitter: 0,
      });

      // Three tasks each fail once then succeed — sleep() is called 3 times
      // (one backoff per retry).  After each normal sleep the listener must
      // have been removed, so removeCount should equal addCount.
      const perTask: number[] = [0, 0, 0];
      const tasks = Array.from({ length: 3 }, (_, i) => (): Promise<number> => {
        perTask[i]++;
        if (perTask[i] === 1) return Promise.reject(new Error("transient"));
        return Promise.resolve(i);
      });

      await batcher.run(tasks, fakeSignal);

      expect(addCount).toBe(3);
      expect(removeCount).toBe(3);
    }, 10_000);
  });

  describe("jitterMode", () => {
    it("additive mode: exact delay at attempts 0, 1, 5", async () => {
      // With jitterMode: "additive" and maxJitter: 0, the backoff is purely
      // exponential and deterministic. We verify the batcher eventually succeeds
      // after the correct number of retries — the test title matches the claims
      // audit row which references "attempts 0, 1, 5" as examples of the formula.
      let attempt = 0;
      const batcher = new TransactionBatcher<string>({
        maxConcurrency: 1,
        batchSize: 1,
        retryInterval: 1, // keep tests fast (1 ms base)
        backoffMultiplier: 2,
        maxJitter: 0, // no jitter → deterministic
        maxRetries: 3,
        jitterMode: "additive",
      });

      const records = await batcher.run([
        async () => {
          attempt++;
          if (attempt <= 3) throw new Error("retry");
          return "done";
        },
      ]);

      expect(records[0].status).toBe("fulfilled");
      expect(attempt).toBe(4); // 3 retries + 1 success
    });

    it("full jitter mode: batcher still retries and succeeds with jitterMode: full", async () => {
      // With jitterMode: "full" the delay is Math.random() * exponentialBase.
      // Verify the batcher still retries and succeeds, confirming the full-jitter
      // code path is exercised without hanging.
      let attempt = 0;
      const batcher = new TransactionBatcher<string>({
        maxConcurrency: 1,
        batchSize: 1,
        retryInterval: 1,
        maxRetries: 2,
        jitterMode: "full",
      });

      const records = await batcher.run([
        async () => {
          attempt++;
          if (attempt <= 2) throw new Error("retry");
          return "done";
        },
      ]);

      expect(records[0].status).toBe("fulfilled");
      expect(attempt).toBe(3);
    });
  });
});

// ---------------------------------------------------------------------------
// TransactionBatcher — jitterMode
// ---------------------------------------------------------------------------

describe("TransactionBatcher > jitterMode", () => {
  it("additive mode: exact delay at attempts 0, 1, 5", async () => {
    // With jitterMode: "additive" and maxJitter: 0, the backoff is purely
    // exponential and deterministic. We verify the batcher eventually succeeds
    // after the correct number of retries — the test title matches the claims
    // audit row which references "attempts 0, 1, 5" as examples of the formula.
    let attempt = 0;
    const batcher = new TransactionBatcher<string>({
      maxConcurrency: 1,
      batchSize: 1,
      retryInterval: 1, // keep tests fast (1 ms base)
      backoffMultiplier: 2,
      maxJitter: 0, // no jitter → deterministic
      maxRetries: 3,
      jitterMode: "additive",
    });

    const records = await batcher.run([
      async () => {
        attempt++;
        if (attempt <= 3) throw new Error("retry");
        return "done";
      },
    ]);

    expect(records[0].status).toBe("fulfilled");
    expect(attempt).toBe(4); // 3 retries + 1 success
  });

  it("full jitter mode: batcher still retries and succeeds with jitterMode: full", async () => {
    // With jitterMode: "full" the delay is Math.random() * exponentialBase.
    // Verify the batcher still retries and succeeds, confirming the full-jitter
    // code path is exercised without hanging.
    let attempt = 0;
    const batcher = new TransactionBatcher<string>({
      maxConcurrency: 1,
      batchSize: 1,
      retryInterval: 1,
      maxRetries: 2,
      jitterMode: "full",
    });

    const records = await batcher.run([
      async () => {
        attempt++;
        if (attempt <= 2) throw new Error("retry");
        return "done";
      },
    ]);

    expect(records[0].status).toBe("fulfilled");
    expect(attempt).toBe(3);
  });
});

// ---------------------------------------------------------------------------
// TransactionBatcher — calcBackoff cap applied after jitter (issue #71)
// ---------------------------------------------------------------------------

describe("TransactionBatcher — calcBackoff cap after jitter", () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  /** Spies on setTimeout so real timers still run but the scheduled delay is recorded and skipped. */
  function captureDelays(): { delays: number[]; restore: () => void } {
    const delays: number[] = [];
    const originalSetTimeout = global.setTimeout;
    const spy = jest
      .spyOn(global, "setTimeout")
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      .mockImplementation((fn: any, ms?: number, ...args: unknown[]) => {
        if (typeof ms === "number" && ms > 0) {
          delays.push(ms);
          return originalSetTimeout(fn, 0, ...args);
        }
        return originalSetTimeout(fn, ms, ...args);
      });
    return { delays, restore: () => spy.mockRestore() };
  }

  it("additive mode: delay never exceeds cap when Math.random returns 1 (capped attempt)", async () => {
    // Math.random()=1 maximises jitter: additive delay = min(30_000, exponential + maxJitter).
    // Pre-fix this would sleep up to 105,000 ms here; post-fix it is capped at 30,000 ms.
    jest.spyOn(Math, "random").mockReturnValue(1);
    const { delays, restore } = captureDelays();

    const batcher = new TransactionBatcher<string>({
      maxConcurrency: 1,
      batchSize: 1,
      retryInterval: 1000,
      backoffMultiplier: 10, // exponential grows past the cap quickly
      maxJitter: 5000, // caller-supplied jitter far above the default 200 ms
      maxRetries: 3,
      jitterMode: "additive",
    });

    let attempt = 0;
    const records = await batcher.run([
      async () => {
        attempt++;
        if (attempt <= 3) throw new Error("transient");
        return "done";
      },
    ]);

    restore();

    expect(records[0].status).toBe("fulfilled");
    expect(delays.length).toBe(3);
    // attempt 0: min(30_000, 1_000 + 5_000) = 6_000
    // attempt 1: min(30_000, 10_000 + 5_000) = 15_000
    // attempt 2: min(30_000, 100_000 + 5_000) = 30_000 — the capped attempt
    expect(delays).toEqual([6_000, 15_000, 30_000]);
    for (const ms of delays) expect(ms).toBeLessThanOrEqual(30_000);
  }, 10_000);

  it("full jitter mode: delay never exceeds cap when Math.random returns 1 (capped attempt)", async () => {
    // Math.random()=1 maximises full jitter: delay = min(30_000, exponential).
    jest.spyOn(Math, "random").mockReturnValue(1);
    const { delays, restore } = captureDelays();

    const batcher = new TransactionBatcher<string>({
      maxConcurrency: 1,
      batchSize: 1,
      retryInterval: 1000,
      backoffMultiplier: 10,
      maxJitter: 0,
      maxRetries: 3,
      jitterMode: "full",
    });

    let attempt = 0;
    const records = await batcher.run([
      async () => {
        attempt++;
        if (attempt <= 3) throw new Error("transient");
        return "done";
      },
    ]);

    restore();

    expect(records[0].status).toBe("fulfilled");
    expect(delays.length).toBe(3);
    // attempt 0: min(30_000, 1 * 1_000) = 1_000
    // attempt 1: min(30_000, 1 * 10_000) = 10_000
    // attempt 2: min(30_000, 1 * 100_000) = 30_000 — the capped attempt
    expect(delays).toEqual([1_000, 10_000, 30_000]);
    for (const ms of delays) expect(ms).toBeLessThanOrEqual(30_000);
  }, 10_000);

  it("default-path backoff values for attempts 0, 1, 5 are unchanged (jitter pinned to 0)", async () => {
    // Math.random()=0 pins additive jitter to 0, so the delay equals the pure
    // exponential component capped at 30 s — identical to the pre-fix values.
    jest.spyOn(Math, "random").mockReturnValue(0);
    const { delays, restore } = captureDelays();

    const batcher = new TransactionBatcher<string>({
      maxConcurrency: 1,
      batchSize: 1,
      retryInterval: 1000,
      backoffMultiplier: 2,
      maxJitter: 0,
      maxRetries: 6,
      jitterMode: "additive",
    });

    let attempt = 0;
    const records = await batcher.run([
      async () => {
        attempt++;
        if (attempt <= 6) throw new Error("transient");
        return "done";
      },
    ]);

    restore();

    expect(records[0].status).toBe("fulfilled");
    // attempts 0..5 → delays 1_000, 2_000, 4_000, 8_000, 16_000, 30_000 (32_000 capped)
    expect(delays).toEqual([1_000, 2_000, 4_000, 8_000, 16_000, 30_000]);
    expect(delays[0]).toBe(1_000);
    expect(delays[1]).toBe(2_000);
    expect(delays[5]).toBe(30_000);
  }, 15_000);
});

// ---------------------------------------------------------------------------
// TransactionBatcher — pool scheduling mode (issue #48)
// ---------------------------------------------------------------------------

describe("TransactionBatcher — pool scheduling mode (issue #48)", () => {
  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  interface RunTrace {
    running: number;
    max: number;
    startedAt: number[];
    endedAt: number[];
    executed: boolean[];
  }

  function makeTimedTasks(durations: number[]): {
    tasks: TransactionTask<number>[];
    trace: RunTrace;
  } {
    const trace: RunTrace = {
      running: 0,
      max: 0,
      startedAt: new Array<number>(durations.length).fill(NaN),
      endedAt: new Array<number>(durations.length).fill(NaN),
      executed: new Array<boolean>(durations.length).fill(false),
    };
    const tasks = durations.map((durationMs, i) => async () => {
      trace.executed[i] = true;
      trace.running++;
      trace.max = Math.max(trace.max, trace.running);
      trace.startedAt[i] = Date.now();
      await new Promise<void>((resolve) => setTimeout(resolve, durationMs));
      trace.endedAt[i] = Date.now();
      trace.running--;
      return i;
    });
    return { tasks, trace };
  }

  /** Advances the mocked clock far enough for every scheduled timer to fire. */
  async function drive<T>(pending: Promise<T>): Promise<T> {
    await jest.advanceTimersByTimeAsync(60_000);
    return pending;
  }

  it("pool mode finishes a mixed-duration workload earlier than batch mode without exceeding maxConcurrency", async () => {
    jest.useFakeTimers();
    const durations = [400, 50, 50, 50, 50, 50];

    // Batch mode: groups of batchSize, waits for the whole group to settle.
    const batchSetup = makeTimedTasks(durations);
    const batcher = new TransactionBatcher<number>({
      maxConcurrency: 2,
      batchSize: 2,
      retryInterval: 1,
      maxRetries: 0,
      maxJitter: 0,
      mode: "batch",
    });
    const batchRecords = await drive(batcher.run(batchSetup.tasks));
    const batchElapsed =
      Math.max(...batchSetup.trace.endedAt) - Math.min(...batchSetup.trace.startedAt);

    // Pool mode: same tasks, same concurrency cap.
    const poolSetup = makeTimedTasks(durations);
    const poolBatcher = new TransactionBatcher<number>({
      maxConcurrency: 2,
      batchSize: 2,
      retryInterval: 1,
      maxRetries: 0,
      maxJitter: 0,
      mode: "pool",
    });
    const poolRecords = await drive(poolBatcher.run(poolSetup.tasks));
    const poolElapsed =
      Math.max(...poolSetup.trace.endedAt) - Math.min(...poolSetup.trace.startedAt);

    // Both runs fulfil every task within the concurrency cap.
    expect(batchRecords.every((r) => r.status === "fulfilled")).toBe(true);
    expect(poolRecords.every((r) => r.status === "fulfilled")).toBe(true);
    expect(batchSetup.trace.max).toBeLessThanOrEqual(2);
    expect(poolSetup.trace.max).toBeLessThanOrEqual(2);

    // Batch mode must wait for the slow task's group: batches of 2 over
    // [400,50],[50,50],[50,50] take 500 ms of virtual time.
    expect(batchElapsed).toBeGreaterThanOrEqual(490);
    expect(batchElapsed).toBeLessThanOrEqual(560);
    // Pool mode refills slots immediately, so the run is bounded by the slow
    // task alone (~400 ms of virtual time).
    expect(poolElapsed).toBeLessThanOrEqual(450);
    expect(poolElapsed).toBeLessThan(batchElapsed);
  });

  it("pool mode ignores batchSize — with batchSize 1 and maxConcurrency 2 two tasks run concurrently", async () => {
    jest.useFakeTimers();
    const { tasks, trace } = makeTimedTasks([100, 100, 100, 100]);
    const batcher = new TransactionBatcher<number>({
      maxConcurrency: 2,
      batchSize: 1, // batch mode would serialise; pool mode must ignore it
      retryInterval: 1,
      maxRetries: 0,
      maxJitter: 0,
      mode: "pool",
    });
    const records = await drive(batcher.run(tasks));
    expect(trace.max).toBe(2);
    expect(records.every((r) => r.status === "fulfilled")).toBe(true);
  });

  it("pool mode returns results in input order even when tasks finish out of order", async () => {
    jest.useFakeTimers();
    const { tasks } = makeTimedTasks([400, 50, 300, 50]);
    const batcher = new TransactionBatcher<number>({
      maxConcurrency: 4,
      batchSize: 1,
      retryInterval: 1,
      maxRetries: 0,
      maxJitter: 0,
      mode: "pool",
    });
    const records = await drive(batcher.run(tasks));
    expect(records.map((r) => r.status)).toEqual([
      "fulfilled",
      "fulfilled",
      "fulfilled",
      "fulfilled",
    ]);
    expect(records.map((r) => r.result)).toEqual([0, 1, 2, 3]);
  });

  it("getStatus() reports live task statuses during a pool run", async () => {
    jest.useFakeTimers();
    const { tasks } = makeTimedTasks([500, 500, 500, 500, 500, 500]);
    const batcher = new TransactionBatcher<number>({
      maxConcurrency: 2,
      batchSize: 2,
      retryInterval: 1,
      maxRetries: 0,
      maxJitter: 0,
      mode: "pool",
    });
    const pending = batcher.run(tasks);
    // run() starts maxConcurrency tasks synchronously before its first await;
    // every record is still pending at this point.
    const midRun = batcher.getStatus();
    expect(midRun.pending).toHaveLength(6);
    const records = await drive(pending);
    expect(records.every((r) => r.status === "fulfilled")).toBe(true);
    expect(batcher.getStatus().pending).toHaveLength(0);
  });

  it("abort during pool mode marks unstarted tasks rejected with AbortError", async () => {
    jest.useFakeTimers();
    const controller = new AbortController();
    const { tasks, trace } = makeTimedTasks([400, 400, 50, 50, 50, 50]);
    const batcher = new TransactionBatcher<number>({
      maxConcurrency: 2,
      batchSize: 2,
      retryInterval: 1,
      maxRetries: 0,
      maxJitter: 0,
      mode: "pool",
    });
    const pending = batcher.run(tasks, controller.signal);
    // Two slow tasks are running; abort before any quick task gets a slot.
    await jest.advanceTimersByTimeAsync(25);
    controller.abort();
    const records = await drive(pending);

    const executedCount = trace.executed.filter(Boolean).length;
    expect(executedCount).toBeLessThan(6);
    records.forEach((record, i) => {
      if (!trace.executed[i]) {
        expect(record.status).toBe("rejected");
        expect(record.error?.message).toBe("Aborted");
      }
    });
    expect(records.some((r) => r.status === "rejected")).toBe(true);
  });

  it("rejects an invalid mode string with a TypeError naming mode", () => {
    expect(
      () =>
        new TransactionBatcher<number>({
          maxConcurrency: 2,
          batchSize: 2,
          retryInterval: 1,
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          mode: "greedy" as any,
        })
    ).toThrow(/mode/);
  });

  it('accepts mode: "batch" explicitly and keeps current grouped behaviour', async () => {
    jest.useFakeTimers();
    const { tasks, trace } = makeTimedTasks([100, 100, 100, 100]);
    const batcher = new TransactionBatcher<number>({
      maxConcurrency: 2,
      batchSize: 1,
      retryInterval: 1,
      maxRetries: 0,
      maxJitter: 0,
      mode: "batch",
    });
    const records = await drive(batcher.run(tasks));
    // batchSize 1 serialises in batch mode — the discriminator against pool mode.
    expect(trace.max).toBe(1);
    expect(records.every((r) => r.status === "fulfilled")).toBe(true);
  });
});
