// ESLint flat config (issue #84)
//
// Rule justifications:
//
// @typescript-eslint/no-floating-promises
//   A promise that is neither awaited nor explicitly voided can swallow errors
//   silently. In this codebase the onEvent fire-and-forget path in
//   horizonEventHandler.ts is the canonical case; it must be annotated `void`
//   so the intent is explicit and new unhandled paths are caught by the linter.
//
// @typescript-eslint/no-misused-promises
//   Catches promises passed to callbacks that expect a void/boolean return,
//   e.g. event-handler props, Array.filter. TypeScript cannot see this.
//
// no-async-promise-executor
//   An async function passed to `new Promise()` means the outer promise never
//   rejects on an async throw inside it. Use an async IIFE or refactor instead.
//
// prefer-promise-reject-errors
//   `reject(nonError)` makes `.catch(e => e.message)` blow up at the call site.
//   Rejecting with an Error object is the universal contract.
//
// eqeqeq
//   `==` coerces types in ways that have caused production bugs (null == undefined,
//   0 == false). This codebase uses strict TypeScript but `==` can still appear.
//
// @typescript-eslint/no-unused-vars
//   Extends the built-in rule to cover type parameters and function arguments.
//   Exported symbols are ignored (`ignoreRestSiblings: true`, varsIgnorePattern
//   for symbols starting with _) so the existing _sr / _ev destructuring is fine.
//
// @typescript-eslint/no-explicit-any
//   Set to "warn" only: some RPC/SDK integration points legitimately use unknown
//   shapes from external code. Errors from this rule would need suppressions in
//   too many places and reduce signal for real issues.

import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import prettierConfig from 'eslint-config-prettier';

export default tseslint.config(
  // Apply ESLint recommended rules
  js.configs.recommended,

  // Apply typescript-eslint recommended rules (type-checked)
  ...tseslint.configs.recommendedTypeChecked,

  // Disable formatting rules that conflict with Prettier (must be last)
  prettierConfig,

  // TypeScript project context for type-aware rules
  {
    languageOptions: {
      parserOptions: {
        project: ['./tsconfig.eslint.json'],
        tsconfigRootDir: import.meta.dirname,
      },
    },
  },

  // Rule customisations for src/ and tests/
  {
    files: ['src/**/*.ts', 'tests/**/*.ts'],
    rules: {
      // --- Promise safety -------------------------------------------------
      '@typescript-eslint/no-floating-promises': 'error',
      '@typescript-eslint/no-misused-promises': 'error',
      'no-async-promise-executor': 'error',
      'prefer-promise-reject-errors': 'error',

      // --- Equality -------------------------------------------------------
      eqeqeq: ['error', 'always', { null: 'ignore' }],

      // --- Unused symbols -------------------------------------------------
      '@typescript-eslint/no-unused-vars': [
        'error',
        {
          vars: 'all',
          args: 'after-used',
          varsIgnorePattern: '^_',
          argsIgnorePattern: '^_',
          ignoreRestSiblings: true,
          caughtErrors: 'all',
          caughtErrorsIgnorePattern: '^_',
        },
      ],
      // Turn off the base rule — the TS-aware one above covers it
      'no-unused-vars': 'off',

      // --- any usage (warning only — integration boundary reality) --------
      '@typescript-eslint/no-explicit-any': 'warn',
    },
  },

  // Relax rules in test files — many test helpers fire
  // expect().resolves chains without an explicit return or await,
  // mock functions need async signatures for type compat without having
  // await expressions, and control character tests require no-control-regex off.
  {
    files: ['tests/**/*.ts'],
    rules: {
      '@typescript-eslint/no-floating-promises': 'warn',
      '@typescript-eslint/no-misused-promises': 'warn',
      '@typescript-eslint/no-unsafe-assignment': 'off',
      '@typescript-eslint/no-unsafe-argument': 'off',
      '@typescript-eslint/no-unsafe-member-access': 'off',
      '@typescript-eslint/no-unsafe-call': 'off',
      '@typescript-eslint/no-unsafe-return': 'off',
      // Mock callbacks frequently need async signatures for type compat even
      // without await expressions — disable require-await in tests only.
      '@typescript-eslint/require-await': 'off',
      // Tests deliberately test regex patterns against control characters.
      'no-control-regex': 'off',
    },
  },

  // Exclude generated output, scripts, examples, and testnet helpers
  {
    ignores: [
      'dist/**',
      'node_modules/**',
      'scripts/**',
      'examples/**',
      'testnet/**',
    ],
  }
);
