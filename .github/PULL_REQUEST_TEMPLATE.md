## Summary

<!-- Describe what this PR changes, why it is needed, and link the issue. -->

Closes #

## Evidence (files & symbols)

<!-- List the modified files and key symbols (e.g. src/contractCache.ts — ContractCache.get). -->

- 

## Verification checklist (CONTRIBUTING.md)

Run the full check sequence from `CONTRIBUTING.md` before requesting review:

- [ ] `npm run lint` (`tsc --noEmit`)
- [ ] `npm run build` (`tsc`)
- [ ] `npm test` (unit tests pass without Redis)
- [ ] `npm run check:examples` (`tsc --project tsconfig.examples.json`)
- [ ] `npm run check:readme-examples` (README snippets match `examples/`)
- [ ] `npm run check:claims` (`docs/claims-audit.md` `test-backed` rows match `tests/`)
- [ ] `npm run check:config-docs` (`*Config` / `*Options` properties documented in `docs/configuration.md`)
- [ ] `npm run check:publint` (`package.json` exports and tarball contents valid)
- [ ] `npm run check:attw` (TypeScript module resolution passes)

## Tests

<!-- Confirm what tests were added or updated in tests/ for every behaviour change. -->

- [ ] Added or updated unit tests in `tests/` for the behaviour change
- [ ] Added or updated integration tests in `tests/integration/` (if Redis behaviour changed)

## Claims audit (`docs/claims-audit.md`)

<!-- State which claim row(s) were added or updated, or explain why no claim row applies. -->

- [ ] Added or updated `docs/claims-audit.md` row(s) (`#...`) with `test-backed` status and exact test file + title (or N/A: _____________________)

## Changelog (`CHANGELOG.md`)

- [ ] Added a short dated entry under `## [Unreleased]` in `CHANGELOG.md`

## Documentation & examples

- [ ] Updated `docs/configuration.md` if any `*Config` / `*Options` property was added or changed
- [ ] Updated `README.md` (including the repository-structure tree if files were added/removed) and `examples/` if applicable
- [ ] Updated `SECURITY.md` if threat-model or security guidance changed
