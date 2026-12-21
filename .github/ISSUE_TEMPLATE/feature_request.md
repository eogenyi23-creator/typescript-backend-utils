---
name: Feature request
about: Propose a feature or improvement with file + symbol evidence, expected vs actual behaviour, and reproduction
title: "[Feature]: "
labels: enhancement
assignees: ""
---

## Evidence (file + symbol)

- **File(s):** `src/...` (or `docs/...`, `scripts/...`, `.github/...`)
- **Symbol(s):** `ClassName` / `functionName` / `*Config` or `*Options` interface
- **Related claim row (if any):** `docs/claims-audit.md` `#...`

## Expected vs actual behaviour

### Actual behaviour
What is missing, awkward, or unaddressed in the current implementation or repository setup?

### Expected behaviour
Describe the proposed API, configuration option, or behaviour and why it belongs in this standalone toolkit.

## Reproduction

Show a concrete usage example, failing workflow, or caller snippet demonstrating the gap today:

```typescript
// Current limitation or desired usage
```

## Out of scope

Explicitly list what this change will **not** include (e.g. new runtime dependencies, cross-module imports, unrelated refactors).

## Acceptance criteria

- [ ] Behaviour implemented without breaking standalone module isolation (`src/` files do not cross-import)
- [ ] Tests added or updated in `tests/` covering the new behaviour and edge cases
- [ ] `docs/claims-audit.md` row(s) added or updated (`test-backed` with exact test file and title)
- [ ] `docs/configuration.md` updated if any `*Config` or `*Options` property was added
- [ ] `README.md` and `examples/` updated if public API or repository structure changed
- [ ] Short dated entry added under `[Unreleased]` in `CHANGELOG.md`
- [ ] Required checks pass: `npm run lint`, `npm run build`, `npm test`, `npm run check:examples`, `npm run check:readme-examples`, `npm run check:claims`, `npm run check:config-docs`, `npm run check:publint`, `npm run check:attw`

## Claims audit & docs impact

List any `docs/claims-audit.md` rows to add/update, `docs/configuration.md` properties, `SECURITY.md` considerations, or `README.md` / `examples/` updates required.
