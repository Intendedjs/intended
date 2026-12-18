# @intendedjs/codemod

Converts Mocha, Jest, Vitest and node:test suites to [Intended](https://intendedjs.com/). The output is plain Intended code with no compatibility shim.

```sh
npx @intendedjs/codemod 'test/**/*.js'              # Mocha: rewrites and renames to *.intent.js
npx @intendedjs/codemod src/**/*.test.ts            # Jest / Vitest: *.test.ts → *.intent.ts
npx @intendedjs/codemod 'test/**/*.js' --dry-run    # report only
```

After converting at least one `.ts`, `.mts` or `.tsx` file, the CLI writes `intended.config.ts` (`.mts` when `package.json` is not `"type": "module"`) in the working directory with `resolveExtensions: true`, so extensionless and `.js`/`.mjs` TypeScript imports keep working. If an `intended.config.*` already exists, it is left unchanged and a TODO asks you to add the setting. `--dry-run` writes no config. tsconfig (or jsconfig) `paths` in the working directory are copied into `alias`, so aliased imports keep working; with no TypeScript files converted, the config is written for them alone. Supported Vite/Vitest aliases and Jest `moduleNameMapper` rules are copied too; see [Alias migration](#alias-migration). JSX uses the test project's installed TypeScript peer. A Jest `testEnvironment` or Vitest `test.environment` of `jsdom` or `happy-dom` becomes the config's `environment` (install that package); other environments and per-file `@jest-environment` / `@vitest-environment` docblocks are TODOs. Code with `enum` or parameter properties needs `transformTypes: true` as well (see [Configuration](https://intendedjs.com/configuration/)).

| Source | Becomes |
| --- | --- |
| `describe` / `context` / `suite` | `feature` |
| `it` / `test` / `specify` | `intent` (single-step form when no hooks apply) |
| `before` / `beforeAll` / `suiteSetup`, `after` / `afterAll` / `suiteTeardown` | a worker-scoped environment per suite, `.given(suiteHooks1)` |
| `beforeEach` / `setup`, `afterEach` / `teardown` | a reusable `step` running outer hooks first, with `afterEach` as cleanups (inner first) |
| `this.timeout(n)` in a test or suite, or a numeric 3rd argument | `{ timeout: n }`, inherited by nested intents |
| `this.skip()` in a function test or `beforeEach` | `t.skip()`: report skipped, stop execution and run registered cleanup/entered-suite `afterEach` hooks |
| `this.retries(n)` / `this.retries()` in a function test | `t.retries(n)` / `t.retries()`, preserving runtime conditions and changes across attempts |
| Suite `this.retries(n)` setters | A declaration-order budget copied into each intent's `{ retries }`, inherited by nested suites. Expressions are evaluated once where the setter ran |
| `this.slow(n)` | removed |
| `done` callbacks | a promise |
| node:test's test context (`test('x', t => ...)`, `beforeEach(t => ...)`, `done` second) | Intended's tools: `(_, t) => ...`, with `t.after` as `t.cleanup` and `t.name` as `t.title`; `t.mock` and `t.signal` are kept. Helpers declared in the same file that receive `t` are rewritten too. A test that only runs subtests (`await t.test(title, fn)`, also inside loops or nested) becomes a `feature` of intents. Other members (`t.plan`, `t.diagnostic`, ..., and `t.test` beside other uses of `t`), several `t.after` hooks in one test (Intended runs cleanups in reverse) and a context passed elsewhere are reported |
| Shared `this` (`this.user = ...` in a hook, read in a test) | a per-suite object (`mochaThis1`) that tests and hooks are bound to. Nested suites inherit from their parent's, as in Mocha. TypeScript functions get a `this: any` parameter |
| `xit`, `xdescribe`, `.skip`, `.only` (on suites too) | `intent.skip` / `intent.only` on every intent inside |
| `it('title')` without a body | `intent.todo` |
| `it.each` / `test.each` tables (arrays, `as const` constants in the file, template tables) | `intent.each`. Object rows stay as they are; array and primitive rows become `({ value: [a, b] })` / `({ value: n })`. Titles: `$key` stays, `%s`/`%i`/... become `$value.0`, `$value.1`, ..., `%#` and `$#` become `$index` |
| `describe.each` array or tagged template tables, including string-valued title expressions; and `it.each` / `test.each` whose rows are not a literal table | A `for` loop around `feature` or `intent`. Array rows spread into parameters; tagged rows are objects. Titles go through `eachTitle` from `intended/compat`, which formats placeholders with `util.format` as Vitest and Jest do. Dynamic suite titles and optional arguments are evaluated once after the rows. Ambiguous titles get a `[row index]` suffix, with a NOTE, unless they contain an index placeholder |
| `require('mocha')`, framework imports | removed; `require('intended')` in CommonJS files, `import` otherwise |
| Chai, `node:assert`, `expect` from Jest/Vitest | kept. Vitest-imported `expect(...).to.equal(...)` becomes an explicit `===` assertion; `.to.deep.equal(...)` becomes `.toEqual(...)`. Other Vitest Chai chains need manual conversion; separately imported Chai remains intact |
| Vitest's `assert` (global or imported from `vitest`, Chai's API) | `node:assert`, with `deepEqual` as `deepStrictEqual`. Methods that mean something else in Node (`throws`, `include`, `isTrue`, ...) are TODOs |
| `vi.fn()` / `jest.fn(impl)`, `spyOn(object, 'method')` | `t.mock.fn(...)`, `t.mock.method(...)` inside converted tests and per-test hooks. Module/suite-level `fn` uses an imported `mock` from `node:test` |
| `fn().mockImplementation(f)` / `.mockReturnValue(v)` / `.mockResolvedValue(v)` / `.mockRejectedValue(e)` | a Node mock with the corresponding implementation. Values are captured at creation, including objects and mutable variables |
| Standalone `spy.mockImplementation(f)`, `spy.mockReturnValue(v)`, `spy.mockResolvedValue(v)`, `spy.mockRejectedValue(e)`, `spy.mockClear()` | `spy.mock.mockImplementation(...)`, `spy.mock.resetCalls()` |
| Standalone `mockImplementationOnce` / `mockReturnValueOnce` / `mockResolvedValueOnce` / `mockRejectedValueOnce` | One FIFO implementation queue per spy, shared across aliases, loops and nested callbacks. Return/resolved/rejected values are captured when queued |
| `spy.mock.results`, `spy.mock.instances`, `spy.mock.contexts` | Metadata recorded before invocation, including incomplete/recursive calls, `throw undefined`, returned promises, receivers and Jest/Vitest constructor differences. Clear/reset starts fresh arrays |
| `spy.mock.calls`, `spy.mock.lastCall` | `spy.mock.calls.map((c) => c.arguments)`, `spy.mock.calls.at(-1)?.arguments`. `spy.mock.calls.length` stays as it is |
| `useFakeTimers()` / `useRealTimers()` | `t.clock.install()` / `t.clock.uninstall()` |
| `useFakeTimers({ now, toFake, shouldAdvanceTime, advanceTimeDelta })` | `t.clock.install({ now, apis, advanceWithRealTime })`. Literal `toFake` lists support Node's timer APIs and their clear functions; other APIs become TODOs. Real advancement defaults to 20 ms. |
| `advanceTimersByTime(ms)` / `advanceTimersByTimeAsync(ms)` | `t.clock.tick(ms)` / `t.clock.tickAsync(ms)` |
| `advanceTimersToNextTimer()` / `advanceTimersToNextTimerAsync()` | `t.clock.next()` / `t.clock.nextAsync()` |
| `runAllTimers()` / `runAllTimersAsync()` | `t.clock.runAll()` / `t.clock.runAllAsync()` |
| `runOnlyPendingTimers()` / `runOnlyPendingTimersAsync()` | `t.clock.runOnlyPending()` / `t.clock.runOnlyPendingAsync()` |
| `getTimerCount()` / `setSystemTime(numberOrDate)` | `t.clock.pending()` / `t.clock.setTime(numberOrDate)` |
| `getMockedSystemTime()` / `now()` | `t.clock.now()` (milliseconds) |
| `restoreAllMocks()` when no `fn` implementation was changed | `t.mock.restoreAll()` |
| Top-level `vi.mock(path[, factory])` / `jest.mock(path[, factory])` | `mockImport` (ADR 0006): hoisted setup runs first, then each factory runs once before project-local imports, the file's project-local imports load through one `mockImport` call with those mocks, and imports of a mocked module read its mock, so spy assertions keep working. `importOriginal`, `vi.importActual` and `jest.requireActual` in the factory become `import()` of the real module. Without a factory, `automock(await import(path))` creates the spies. Converted only when every module mock in the file can be |
| Top-level `vi.hoisted(() => ...)` | The inline callback runs once before factories and project-local imports. Destructuring, standalone calls and `await vi.hoisted(async () => ...)` keep their values and order |
| `vi.stubGlobal(key, value)` / `vi.stubEnv(key, value)` | `t.stubGlobal` / `t.stubEnv`, restored when the intent ends (after `afterEach`, including on failure). A NOTE marks the first one: Vitest keeps stubs for later tests unless `unstubGlobals` / `unstubEnvs` is set |
| `vi.unstubAllGlobals()` / `vi.unstubAllEnvs()` | Restore the first values saved by that intent and clear the saved state; later stubs start a new cycle |
| `vi.waitFor(callback, options?)` / `vi.waitUntil(callback, options?)` | `t.waitFor` / `t.waitUntil`. `waitFor` retries errors and returns any successful value; `waitUntil` retries falsy values and stops on errors. Async checks never overlap |
| `spy.mockReset()` / `spy.mockRestore()` | Reset call history and pending once calls. Jest resets to an empty implementation; Vitest resets to the initial function/method implementation. Restore also reinstates the original method descriptor, deleting an inherited method override |
| `vi.resetAllMocks()` / `jest.resetAllMocks()` | Reset all registered mocks from this converted file, including unnamed functions, shared spies and automocked exports |
| `vi.mocked(x)` | `x` |
| `clearAllMocks()` when every spy shared across tests is a variable in scope | `spy.mock.resetCalls()` for each of them. Spies made inside a test or hook are fresh per intent and need none |
| `spyOn(obj, 'm').mockReturnValue(v)` (and `mockImplementation`, `mockResolvedValue`, `mockRejectedValue`) | `t.mock.method(obj, 'm', impl)`, restored when the intent ends |
| Tests declared inside ordinary loops or `.forEach` | A title made from the loop's values stays as written. A title no iteration can change is numbered `(1)`, `(2)`... with a NOTE, as Intended ids come from titles. If a title made from values repeats at run time, Intended's duplicate-title error says to add the index |
| Empty or repeated test titles in one suite | `'untitled'`, `'title (2)'`, printed as a NOTE (not a TODO): Intended ids come from titles |

These rules apply to imported or global `vi` and `jest`, including named import aliases and CommonJS destructuring. Test functions and per-test hooks receive Intended's tools as a second argument; callback-style tests keep their `done` argument. Module-level functions use a global tracker cleanup registered before each intent. Declaration-time method mocks and timers are left as inert TODOs: Intended discovers multiple files before running intents, so an intent cleanup would be too late to isolate those side effects. Move them into `beforeEach` to get per-intent isolation. Node timers cover the listed APIs, including their clear functions, but do not fake Vitest/Jest's additional clocks such as `performance` or `hrtime`.

Mappings follow [Node 22's MockTracker, MockFunctionContext and MockTimers APIs](https://nodejs.org/download/release/v22.22.0/docs/api/test.html), [Vitest's mock API](https://vitest.dev/api/mock.html), [Vitest's timer API](https://vitest.dev/api/vi.html), [Jest's mock API](https://jestjs.io/docs/mock-function-api) and [Jest's timer API](https://jestjs.io/docs/jest-object). Unsupported expressions are commented out and replaced with `undefined`, and their original source lines are reported through the CLI's existing TODO mechanism. Review those TODOs before running the converted suite.

Reported as TODOs, because they cannot be converted safely:

- Test `.each` tables that take a `done` callback, unreadable or duplicate tagged-table headers, incomplete tagged rows, and suite table callbacks that are not inline functions or have explicit `this` parameters. Dynamic suite titles must resolve to strings
- `this.skip()` in worker hooks or `afterEach`, retry controls in hooks, suite retry getters, control-method return-value chains and arrow callbacks using Mocha `this`: migrate these lifetimes explicitly
- `this.currentTest` / `this.test` (Mocha's runtime objects)
- `this` inside an arrow function (it is the suite's, not the test context)
- Module/suite/worker-scoped method mocks and timers: move them into `beforeEach` or an intent using `t.mock`
- Reset/restore calls on unknown imported spies, return-value chains and declaration/worker-scoped resets: migrate the owning factory or reset the Node context explicitly
- Extracted whole mock contexts, metadata from unknown/external spy origins, and replacing/deleting metadata properties: read supported properties on the converted spy directly or migrate the owning factory
- Mock naming, unsupported creation chains (including once chains), and mock methods used for their return value
- Unsupported or dynamic fake-timer options, accessor spies, type arguments and spread arguments: review the signature and clock behavior
- Repeated fake-timer setup sharing a tracker: Node throws if timers are already enabled; combine setup in one `beforeEach`
- `restoreAllMocks` after changing a `fn` implementation in a file without the mock registry: Node also restores those implementations, whereas Jest/Vitest restore method spies
- `clearAllMocks` when a shared spy has no name in scope (an inline `vi.fn()` in an array or object), unless the file uses the mock registry: reset individual Node mock contexts explicitly
- Module mocks inside a test or hook, with a computed path, or next to `doMock`, `unmock` or `requireMock`, and `jest.requireActual` inside a nested function: use [a reusable given step or serialized shared spy](https://intendedjs.com/writing-intents/#changing-mocks-between-intents). `resetModules`: load a fresh local generation. Omitting a mock affects the new generation, while existing imports stay mocked. Automatic mocks use real exports; manual `__mocks__` lookup and global automocking settings are not supported
- Nested or computed `vi.hoisted` callbacks, multiple declarations in one setup statement, and eager factory/setup reads of ordinary file variables or imported values: use a top-level inline `vi.hoisted` callback for shared setup. Deferred closures may reference later ordinary declarations; they run after initialization. Hoisted setup may read earlier hoisted bindings, and mock factories may read hoisted bindings declared anywhere in the file
- Declaration/worker-scoped stubs, stubs in files with concurrent tests, chained or return-value stub calls, and environment stubs in files using `import.meta.env`: move changes into serial intents or per-intent hooks and restore with `t.cleanup`. The codemod supports Vitest stubs, not nonexistent Jest stub APIs
- Polling at declaration/worker scope, invalid polling signatures and polling in files that install fake timers: move it into an intent or per-intent hook, and advance `t.clock` explicitly when fake time is needed. Jest has no `waitFor` / `waitUntil` APIs to convert
- Any other `vi.*` / `jest.*` member, extracted framework object or unknown spy metadata: use the Node mock API explicitly

Differences to know:

- Tagged suite tables support identifier headers and interpolation cells, including nested object paths in titles. Tagged titles interpolate `$field` / `$#`; printf text stays literal. Dynamic array-table titles use the existing loop printf/property formatting. Unknown or dynamic uniqueness gets the row's index as a suffix, with a NOTE; include `%#` (array tables) or `$#` (tagged tables) to control its placement. Suite callbacks follow Intended's declaration scheduling. Suite timeout/options values still need explicit Intended configuration; extra argument expressions retain their evaluation but are not feature options.

- Converted Mocha retries use nonnegative integer budgets. Each attempt reruns per-intent setup and cleanup. Intended reports a pass after a failure as `flaky`; a final runtime skip remains skipped. Worker-scoped hooks are not retried. Runtime skip aborts the intent signal; previously failed steps and cleanup failures still fail the intent.

- Files using mock metadata, once queues, `mockReset`, `mockRestore` or `resetAllMocks` get a mock registry from `intended/compat` around Node spies, which keeps the metadata, implementations and method descriptors. Their bulk clear/reset/restore operations cover mocks created in that converted file and its automocked exports; factories in other files or external mock registries need manual migration. Standalone calls and expression-body tests/hooks are supported; reset return-value chaining remains a TODO. A clear preserves queued once implementations; reset/restore discard them. Result metadata records promise objects as returns rather than waiting for settlement. Cleanup restores shared initial implementations and method descriptors after `afterEach`, including on failure.

- Converted polling accepts a numeric timeout or `{ timeout, interval, message }`, with defaults of 1000 ms and 50 ms. A deadline also bounds a pending async callback. Timeout/interval values must be finite nonnegative numbers. Fake-timer auto-advancement remains a manual migration.

- Converted stubs are always restored per intent, after its `afterEach` hooks. Share setup through `beforeEach` rather than relying on a prior test's stubs. Environment stubs affect `process.env`; deleting with `undefined` and Vitest's `PROD` / `DEV` / `SSR` boolean normalization are preserved. No bundler `import.meta.env` object is installed.

- Timer calls consistently target `t.clock`, preserving each original `await` or its absence. Timers fire in Vitest's order, each seeing its own deadline as the current time, and async advancement settles promise chains between callbacks. Both all-timer helpers stop after 10,000 callbacks.
- `getMockedSystemTime()` converts to milliseconds, whereas Vitest returns a `Date` or `null`. Review callers that use Date methods. Node clocks require nonnegative wall time and do not fake `performance`, `hrtime`, `nextTick` or `queueMicrotask`. See [clock tools](https://intendedjs.com/writing-intents/#mocks-and-time).
- `after` hooks run when the worker shuts down, not right after their suite. `before` runs once per worker that runs an intent from the suite.
- Mocha runs a suite's own tests before its nested suites. Intended runs intents in declaration order.
- Single-line inline snapshots of a string or a thrown error are rewritten to Intended's format. Other snapshots are kept, but Jest and Vitest store them in another format (quoted strings, `Object {`), so run `intended -u` once after converting and review the diff.
- `.mocharc` settings (`require`, `spec`, root hook plugins) are not converted. Move setup files into an environment and set `timeout` in `intended.config.ts`.

## Alias migration

The CLI reads standard `vitest.config.*` or `vite.config.*` files in the working directory, plus `jest.config.*` or the `jest` field in `package.json`. Supported extensions are `.ts`, `.mts`, `.cts`, `.js`, `.mjs` and `.cjs`; Jest also supports `.json`. A dedicated Vitest config takes precedence over Vite. Multiple files for one config name are reported for manual review.

Config files are parsed as data, without importing dependencies, running plugins or executing project setup. Supported shapes are an exported object, a same-file `const`, an imported `defineConfig(object)`, or `module.exports = object`. Literal constants, `as`/`satisfies`, Node path `resolve`/`join` imports, and `fileURLToPath(new URL('./src', import.meta.url))` can supply paths.

- Vite alias objects and ordered arrays support string `find` values. An alias such as `@` becomes both the exact `@` key and the `@/*` prefix. Filesystem replacements must be absolute, matching [Vite's documented semantics](https://vite.dev/config/shared-options.html#resolve-alias); relative Vite replacements and bare package redirects remain TODOs.
- Jest mapper keys and Vite regex `find` values support anchored exact names such as `^settings$`, and literal prefixes such as `^@/(.*)$`. One `$1` in the replacement becomes `*`; a fixed replacement is also supported. Regex operators in the fixed prefix must be escaped. Arbitrary regexes, flags, fallback arrays and extra captures require manual review.
- Jest `<rootDir>` is expanded using the config's literal `rootDir`, or the config directory by default. Output paths are relative to the generated Intended config, including after conversion of JavaScript-only suites.
- First-match ordering is preserved for supported rules. Unreachable later rules are omitted. An unknown ordered matcher prevents automatic conversion of following rules.
- Explicit framework aliases override tsconfig defaults. Disagreeing overlapping Vite and Jest mappings are omitted with TODOs, including conflicting tsconfig fallbacks. Existing Intended configs remain untouched; the CLI prints settings to add instead.

`moduleNameMapper` rules that map only file extensions (CSS, images) are reported, since Intended loads no assets, and the rules after them still migrate. Dynamic config functions, spreads, computed fields, mutations, setup calls, custom resolvers, environment-dependent paths and Jest projects remain TODOs. Review them before running the converted suite. `--dry-run` leaves tests and configuration unchanged. No bundler plugins, asset transforms or package-resolution behavior are installed by copying aliases.
