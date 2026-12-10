# 0005: Require Node 22.18+ and use native type stripping

- Status: accepted
- Date: 2026-12-07

## Decision

Node 20 reached end of life in April 2026. Node 22.18+ strips TypeScript types by default, so test files and the framework's own sources run unbuilt. The framework uses erasable syntax only (`erasableSyntaxOnly`). Published packages are compiled with `tsc` and `rewriteRelativeImportExtensions`, and `publishConfig` points `exports` and `bin` at `dist/`.

## Consequences

- Zero runtime dependencies and no loader file in the core. An opt-in `resolveExtensions` setting uses Node's built-in synchronous `module.registerHooks` in each worker to resolve extensionless TypeScript imports, `.js`/`.mjs` source imports and folders with `index.ts`.
- Test files use erasable syntax by default. Opt-in `transformTypes: true` enables Node's experimental transform for `enum` and parameter properties in both worker pools.
