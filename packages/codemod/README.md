# @intendedjs/codemod

Converts Mocha, Jest, Vitest and node:test suites to [Intended](../../README.md). The output is plain Intended code with no compatibility shim.

```sh
npx @intendedjs/codemod 'test/**/*.js'              # Mocha: rewrites and renames to *.intent.js
npx @intendedjs/codemod src/**/*.test.ts            # Jest / Vitest: *.test.ts → *.intent.ts
npx @intendedjs/codemod 'test/**/*.js' --dry-run    # report only
```

| Source | Becomes |
| --- | --- |
| `describe` / `context` / `suite` | `feature` |
| `it` / `test` / `specify` | `intent` (single-step form when no hooks apply) |
| `before` / `beforeAll` / `suiteSetup`, `after` / `afterAll` / `suiteTeardown` | a worker-scoped environment per suite, `.given(suiteHooks1)` |
| `beforeEach` / `setup`, `afterEach` / `teardown` | a reusable `step` running outer hooks first, with `afterEach` as cleanups (inner first) |
| `this.timeout(n)` in a test or suite, or a numeric 3rd argument | `{ timeout: n }`, inherited by nested intents |
| `this.slow(n)` | removed |
| `done` callbacks | a promise |
| Shared `this` (`this.user = ...` in a hook, read in a test) | a per-suite object (`mochaThis1`) that tests and hooks are bound to. Nested suites inherit from their parent's, as in Mocha. TypeScript functions get a `this: any` parameter |
| `xit`, `xdescribe`, `.skip`, `.only` (on suites too) | `intent.skip` / `intent.only` on every intent inside |
| `it('title')` without a body | `intent.todo` |
| `it.each` / `test.each` tables (arrays, `as const` constants in the file, template tables) | `intent.each`. Object rows stay as they are; array and primitive rows become `({ value: [a, b] })` / `({ value: n })`. Titles: `$key` stays, `%s`/`%i`/... become `$value.0`, `$value.1`, ..., `%#` and `$#` become `$index` |
| `require('mocha')`, framework imports | removed; `require('intended')` in CommonJS files, `import` otherwise |
| Chai, `node:assert`, `expect` from Jest/Vitest | kept. Failures show expected, actual and a diff |

Reported as TODOs, because they cannot be converted safely:

- `.each` tables whose rows are not literals in the file, that take a `done` callback, and `describe.each` (use a `for` loop)
- `this.skip()` (becomes `return`, so the intent passes instead of skipping)
- `this.retries()` (use `--retries`)
- `this.currentTest` / `this.test` (Mocha's runtime objects)
- `this` inside an arrow function (it is the suite's, not the test context)

Differences to know:

- `after` hooks run when the worker shuts down, not right after their suite. `before` runs once per worker that runs an intent from the suite.
- Mocha runs a suite's own tests before its nested suites. Intended runs intents in declaration order.
- `toMatchSnapshot` and `toMatchInlineSnapshot` calls are kept, but Jest and Vitest store values in another format (quoted strings, `Object {`), so run `intended -u` once after converting and review the diff.
- `.mocharc` settings (`require`, `spec`, root hook plugins) are not converted. Move setup files into an environment and set `timeout` in `intended.config.ts`.
