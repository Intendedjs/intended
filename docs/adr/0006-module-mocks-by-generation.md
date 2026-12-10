# 0006: Module mocks load the code under test in a fresh generation

- Status: accepted
- Date: 2026-12-09

## Context

`jest.mock` and `vi.mock` are the most common reason a Jest or Vitest suite cannot switch. They work because those runners transform each test file: the mock is hoisted above the imports, and every file gets its own module registry.

Intended has neither. Test files are plain ESM, so their static imports link before any code in them runs. Workers keep their modules across files ([ADR 0004](0004-workers-keep-registries.md)), so a module the code under test imports may already be loaded, with its real dependencies, by another file.

Node's `mock.module()` needs `--experimental-test-module-mocks`, replaces a module for the whole worker until restored, and does not reach a module that is already loaded. Probed on Node 22.22: after mocking `db`, a fresh import of `cart` sees the mock, but `cart → service → db` does not when `service` was loaded before.

## Decision

`mockImport` imports the code under test in a new generation, with the mocks that generation sees:

```ts
import { mockImport } from 'intended'

const save = mock.fn()
const { checkout } = await mockImport('./checkout.ts', {
  './db.ts': { save },                          // replaces the module's exports
  'node:fs': { readFileSync: () => '{}' },      // built-ins and packages too
  './prices.ts': (real) => ({ ...real, rate: 2 }), // a partial mock gets the real module
})
```

- A generation is a query tag on module URLs. Intended's resolve hook gives every project file imported from a tagged module the same tag, so `checkout.ts` and all of its project-local dependencies load fresh and link to the generation's mocks. Packages in `node_modules` and built-ins stay shared unless mocked.
- A mocked module is a small generated module whose exports read the mock object, so `export const` names, `default` and live spies all work.
- Specifiers resolve from the calling file, like `import`. An array of entry modules loads them in one generation, so they share one instance of their common dependencies: `const [cart, store] = await mockImport(['./cart.ts', './store.ts'], mocks)`.
- It works at the top of a file (for hoisted `vi.mock`, with top-level `await`) and inside an intent (for `vi.doMock`, or mocks that differ per intent). Each call is a new generation, so mocks never leak to other files or intents, and nothing needs restoring.
- No Node flag is needed; it is built on the same module hooks as `resolveExtensions`.

The codemod converts a file-level `vi.mock(path, factory)` / `jest.mock(path, factory)` by moving the file's project-local imports that are not type-only into one `mockImport` call with those mocks, and binds imports of the mocked module itself to the mock object, so assertions on its spies keep working. Calls without a factory (automock), `vi.hoisted`, and factories that read variables declared later stay TODOs.

## Consequences

- The code under test runs once per generation: its module-level side effects run again, as after `vi.resetModules`. Memory grows with each call, which matters only for very large graphs mocked in many intents.
- A package's own imports are not mocked: mocking `axios` reaches project code that imports it, not another package that does. Jest's registry mocks reach both.
- The test file's own static imports stay real. A value the test needs from the mocked graph comes from `mockImport`'s result.
- `instanceof` and identity checks between a value from the generation and one from a static import of the same project file fail, because they are different module instances.
