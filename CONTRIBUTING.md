# Contributing to typescript-backend-utils

Thank you for taking the time to contribute.

This project provides TypeScript utilities for Stellar and Soroban backend development. Because it is a toolkit rather than a monolithic framework, each module in `src/` is kept standalone with its own tests.

---

## Code of Conduct

Participation in this project is governed by our [Code of Conduct](CODE_OF_CONDUCT.md). By contributing, reporting issues, or participating in discussions, you agree to abide by its terms.

---

## Local Development Setup

### Prerequisites
- **Node.js** 20 or 22 (the CI-tested versions)
- **npm** or **pnpm**
- **Redis** (optional — only needed for `REDIS_URL=redis://localhost:6379 npm run test:integration`)

### Installation and build

1. Fork and clone:
   ```bash
   git clone https://github.com/eogenyi23-creator/typescript-backend-utils
   cd typescript-backend-utils
   ```
2. Install dependencies:
   ```bash
   npm install
   ```
3. Verify the build:
   ```bash
   npm run build
   ```

---

## Code quality

### Type check and lint

```bash
npm run lint
```

This runs `tsc --noEmit` and ESLint over `src/` and `tests/`. Use `npm run typecheck` to run only the TypeScript compiler check. Use `npm run lint:fix` to auto-fix ESLint violations, and `npm run format` to run Prettier.

The ESLint flat config (`eslint.config.js`) uses `@typescript-eslint/recommendedTypeChecked` with a small justified rule set. Each rule has a one-line justification comment in the config file. `eslint-config-prettier` disables formatting rules so ESLint and Prettier never conflict.

`.prettierrc` matches the dominant existing style in `src/`: double quotes, `es5` trailing commas, 100-character print width.

### Unit tests

```bash
npm test
```

Runs all tests in `tests/` except `tests/integration/`. No Redis required.

```bash
npm run test:coverage
```

Same, with a coverage report. Coverage thresholds are enforced per file in
`jest.config.js`. Thresholds are **ratchets**: raise them when coverage improves,
never lower them. When adding a new code path, add a test that covers it and
raise the floor if it goes up.

### Integration tests (Redis required)

```bash
REDIS_URL=redis://localhost:6379 npm run test:integration
```

The integration tests in `tests/integration/redis.test.ts` are skipped with a clear message when `REDIS_URL` is not set.

### Type-check examples

```bash
npm run check:examples
```

Runs `tsc --noEmit` over `examples/` using `tsconfig.examples.json`.

### Verify README snippets match example files

```bash
npm run check:readme-examples
```

### Verify claims audit

```bash
npm run check:claims
```

Checks that every `test-backed` row in `docs/claims-audit.md` names a test file and
test title that actually exist in `tests/`.

### Verify configuration reference

```bash
npm run check:config-docs
```

Checks that every property of every exported `*Config` / `*Options` interface in
`src/` is documented in `docs/configuration.md`. Run this after adding a new option
to any interface — the script fails if the docs do not cover it.

### Verify package exports and type resolution

```bash
npm run check:publint
npm run check:attw
```

`check:publint` runs [publint](https://publint.dev/) to lint the `package.json` exports map and
verify that all referenced files exist in the tarball.

`check:attw` runs [are-the-types-wrong](https://arethetypeswrong.github.io/) to verify that the
TypeScript types resolve correctly under every supported module resolution mode
(`node10`, `node16 from ESM`, `bundler`). The `--ignore-rules cjs-resolves-to-esm` flag is
deliberate: this package is ESM-only. `node16 from CJS` consumers will need a dynamic
`import()` — there is no CommonJS build, by design.

**`main` and `types` fields:** these are kept alongside the exports map as a fallback for
`node10` resolution mode (which does not read `exports`). They must stay in sync with
`exports["."].import` and `exports["."].types` respectively. Do not remove them — `npm run
check:attw` fails under `node10` without them.

**`engines` field:** `package.json` declares `"engines": { "node": ">=20" }` to match the
README and CI matrix. Install on an older Node version will warn (or fail with
`engine-strict` set) rather than producing a silent runtime error.

---

## Architecture principles

1. **Standalone modules:** each file in `src/` works without importing from the others.
2. **Peer dependencies:** `ioredis` and `@stellar/stellar-sdk` stay as `peerDependencies` so consumers are not forced to include them if they use only some modules.
3. **Configurable:** pass server instances, Redis clients, and options in constructors — no hidden global state.

---

## Issue and pull request templates

Use the repository templates when opening issues or pull requests:

- **Bug reports:** [`.github/ISSUE_TEMPLATE/bug_report.md`](.github/ISSUE_TEMPLATE/bug_report.md)
- **Feature requests:** [`.github/ISSUE_TEMPLATE/feature_request.md`](.github/ISSUE_TEMPLATE/feature_request.md)
- **Issue template configuration:** [`.github/ISSUE_TEMPLATE/config.yml`](.github/ISSUE_TEMPLATE/config.yml) disables blank issues and routes security vulnerabilities to [SECURITY.md](SECURITY.md)
- **Pull requests:** [`.github/PULL_REQUEST_TEMPLATE.md`](.github/PULL_REQUEST_TEMPLATE.md)

Every issue should include codebase evidence (`file + symbol`), expected vs actual behaviour, reproduction steps, out-of-scope boundaries, acceptance criteria, and any `docs/claims-audit.md` or documentation impact.

---

## Pull request process

1. Create a focused branch from `main`.
2. Add or update tests for any behaviour change.
3. Update `docs/claims-audit.md` for new or changed factual claims, and add a short dated entry under `[Unreleased]` in `CHANGELOG.md`.
4. Run the full check sequence before opening a PR:
   ```bash
   npm run lint
   npm run build
   npm test
   npm run check:examples
   npm run check:readme-examples
   npm run check:claims
   npm run check:config-docs
   npm run check:publint
   npm run check:attw
   ```
5. Open a PR targeting `main` using [`.github/PULL_REQUEST_TEMPLATE.md`](.github/PULL_REQUEST_TEMPLATE.md), complete the checklist, and ensure CI passes.

---

## Dependency updates and audit

### Dependabot

[`.github/dependabot.yml`](.github/dependabot.yml) opens grouped update PRs every Monday (06:00 UTC):

- **npm, `runtime-peers`**: `@stellar/stellar-sdk` and `ioredis`, the peers consumers inherit. They are never batched with tooling, so a peer bump is reviewed on its own.
- **npm, `dev-tooling-minor-patch`**: minor and patch bumps of the other devDependencies in one PR. Major bumps still arrive one PR each.
- **GitHub Actions, `github-actions`**: every action in one PR.

Nothing auto-merges. Each PR goes through CI and review like any other.

### Pinned Actions

Every `uses:` in `.github/workflows/` pins a full 40-character commit SHA, with the version in a trailing comment (`actions/checkout@<sha> # v4.4.0`). Tags are mutable and a SHA is not. Dependabot updates the SHA and the comment together. If you add an action, pin it the same way. `tests/dependencyAutomation.test.ts` fails on a tag-only `uses:`.

### Dependency audit

[`.github/workflows/audit.yml`](.github/workflows/audit.yml) runs `npm audit` every Monday at 06:00 UTC. You can also run it by hand from the Actions tab (*Dependency audit → Run workflow*). It has two jobs:

- **Audit runtime-facing dependencies** runs `npm audit --omit=dev`, then `node scripts/audit-runtime.mjs`. The peers are installed here as devDependencies, so the first command can't see them. The script resolves the published peer ranges the way a fresh consumer would and audits that tree.
- **Audit full dependency tree** runs `npm audit` over everything, dev tooling included.

**Failure mode:**

- **Scheduled or manual run:** any advisory fails the job, and the run shows red on the Actions tab. GitHub emails the people who watch Actions for a failed scheduled run.
- **Pull request that touches `package.json` / `package-lock.json`:** the jobs run and report, but `continue-on-error` keeps them from blocking the PR. A new upstream advisory shouldn't gate unrelated contributions. Read the job log before merging a dependency change.
- **The job doesn't fix anything.** When it goes red, check whether a Dependabot PR already carries the fix. If none does, open an issue naming the advisory and the affected package. For a runtime peer, say whether the fix needs the peer range raised, since that is a consumer-visible change and goes in `CHANGELOG.md`.

To reproduce locally:

```bash
npm audit --omit=dev
node scripts/audit-runtime.mjs   # AUDIT_LEVEL=high to ignore lower severities
npm audit
```

---

## Security vulnerabilities

Do not report security vulnerabilities via public GitHub issues. See [SECURITY.md](SECURITY.md) for the reporting process.
