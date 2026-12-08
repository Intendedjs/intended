# 0005: Require Node 22.18+ and use native type stripping

- Status: accepted
- Date: 2026-12-07

## Decision

Node 20 reached end of life in April 2026. Node 22.18+ strips TypeScript types by default, so test files and the framework's own sources run unbuilt. The framework uses erasable syntax only (`erasableSyntaxOnly`). Published packages are compiled with `tsc` and `rewriteRelativeImportExtensions`, and `publishConfig` points `exports` and `bin` at `dist/`.

## Consequences

- Zero runtime dependencies and no loader in the core.
- Test files cannot use `enum` or parameter properties. This is documented.
