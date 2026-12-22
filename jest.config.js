/** @type {import('ts-jest').JestConfigWithTsJest} */
export default {
  preset: 'ts-jest',
  testEnvironment: 'node',
  testMatch: ['**/tests/**/*.test.ts'],
  verbose: true,
  moduleNameMapper: {
    '^(\\.{1,2}/.*)\\.js$': '$1',
  },
  transform: {
    '^.+\\.tsx?$': ['ts-jest', { diagnostics: { ignoreCodes: [151002] }, useESM: true }],
  },
  extensionsToTreatAsEsm: ['.ts'],

  // ---------------------------------------------------------------------------
  // Coverage configuration (issue #83)
  //
  // collectCoverageFrom restricts coverage to src/ source files only
  // (src/index.ts is a re-export barrel with no logic of its own).
  //
  // coverageThreshold sets per-file and global floors slightly below the
  // measured baseline (2026-12-30) to absorb minor test-order variation while
  // ensuring regressions fail CI.  These are ratchets: raise them when tests
  // improve coverage, never lower them.
  //
  // Baseline (2026-12-30, unit tests only, no integration):
  //   contractCache.ts       stmts 79.67  branches 76.77  funcs 81.81  lines 81.04
  //   horizonEventHandler.ts stmts 94.92  branches 93.97  funcs 96.00  lines 95.45
  //   rpcRateLimiter.ts      stmts 97.56  branches 95.38  funcs 93.75  lines 97.47
  //   transactionBatcher.ts  stmts 81.81  branches 70.21  funcs 92.00  lines 82.35
  //   wasmPipeline.ts        stmts 95.33  branches 86.20  funcs 89.47  lines 97.75
  //   adapters/{express,fastify,hono}.ts  all 100
  // ---------------------------------------------------------------------------
  collectCoverageFrom: [
    'src/**/*.ts',
    '!src/index.ts',
  ],
  coverageThreshold: {
    // Global floor across all collected src files (~3% below baseline).
    global: {
      statements: 85,
      branches: 81,
      functions: 86,
      lines: 87,
    },
    // Per-file floors (~3% below each file's baseline; rounded down).
    './src/contractCache.ts': {
      statements: 76,
      branches: 73,
      functions: 78,
      lines: 78,
    },
    './src/horizonEventHandler.ts': {
      statements: 92,
      branches: 91,
      functions: 93,
      lines: 93,
    },
    './src/rpcRateLimiter.ts': {
      statements: 95,
      branches: 92,
      functions: 91,
      lines: 95,
    },
    './src/transactionBatcher.ts': {
      statements: 79,
      branches: 67,
      functions: 89,
      lines: 79,
    },
    './src/wasmPipeline.ts': {
      statements: 92,
      branches: 83,
      functions: 86,
      lines: 95,
    },
    './src/adapters/express.ts': {
      statements: 97,
      branches: 97,
      functions: 97,
      lines: 97,
    },
    './src/adapters/fastify.ts': {
      statements: 97,
      branches: 97,
      functions: 97,
      lines: 97,
    },
    './src/adapters/hono.ts': {
      statements: 97,
      branches: 97,
      functions: 97,
      lines: 97,
    },
  },
};
