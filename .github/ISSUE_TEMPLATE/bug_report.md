---
name: Bug report
about: Report a bug with file + symbol evidence, expected vs actual behaviour, and reproduction steps
title: "[Bug]: "
labels: bug
assignees: ""
---

<!-- Do NOT report security vulnerabilities here. Follow SECURITY.md to open a private GitHub security advisory. -->

## Evidence (file + symbol)

- **File(s):** `src/...` (or `tests/...`, `scripts/...`, `docs/...`)
- **Symbol(s):** `ClassName.methodName` / `functionName` / `InterfaceName`
- **Related claim row (if any):** `docs/claims-audit.md` `#...`

## Expected vs actual behaviour

### Expected behaviour
What should happen according to the API contract, docs, or tests?

### Actual behaviour
What happens instead? Include exact error messages, HTTP status codes, or failing output.

## Reproduction

Minimal code snippet, command, or test case that reproduces the issue:

```typescript
// Minimal reproduction
```

**Environment:**
- Node.js version (CI tests 20.x and 22.x):
- `@stellar/stellar-sdk` version:
- `ioredis` version / Redis available?:
- OS:

## Out of scope

List what this issue intentionally does **not** cover so the fix stays focused.

## Acceptance criteria

- [ ] Root cause fixed with no regressions in existing standalone modules
- [ ] Unit tests (and integration tests if Redis-related) added or updated in `tests/`
- [ ] `docs/claims-audit.md` updated if factual claims or test titles change
- [ ] Short dated entry added under `[Unreleased]` in `CHANGELOG.md`
- [ ] Required checks pass: `npm run lint`, `npm run build`, `npm test`, `npm run check:examples`, `npm run check:readme-examples`, `npm run check:claims`, `npm run check:config-docs`, `npm run check:publint`, `npm run check:attw`

## Claims audit & docs impact

Note any rows in `docs/claims-audit.md`, options in `docs/configuration.md`, `SECURITY.md` notes, or `README.md` / `examples/` snippets affected by this bug.
