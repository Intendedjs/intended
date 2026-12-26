# Intended - Roadmap

Source of truth for build progress. Each task names its verification. Spec: `prd.md` (v0.2). Decisions: `docs/adr/`.

Run everything from the repo root:

- `pnpm test` - self-hosted suite (Intended running its own tests): 435 intents
- `pnpm typecheck` - `tsc --noEmit`, including the type-level tests
- `pnpm e2e` - Playwright suites for `examples/shop` (20 intents), `site` (10 intents) and the HTML report (`packages/playwright`, 6 intents), plus the VS Code extension in real VS Code 1.96 and stable (`packages/vscode`, 3 intents)
- `pnpm bench` - synthetic benchmark

Test files below are in `packages/intended/test/` unless a path is given.

## M0: Skeleton

- [x] Monorepo: pnpm workspace, strict ESM, erasable TypeScript, MIT. *Verify:* `pnpm install && pnpm typecheck`.
- [x] Builder DSL `intent(title).given().when().then().and().but()` with phase-typed builders. *Verify:* `types.test-d.ts` (order errors via `@ts-expect-error`).
- [x] `Merge` type: object-literal returns merge, others ignored, later keys win. *Verify:* `types.test-d.ts`, `execution.intent.ts`.
- [x] Collector registry on `globalThis`. *Verify:* `cli.intent.ts` (Discovery).
- [x] Executor: step order, soft `then`, `blocked`, LIFO cleanup, disposables. *Verify:* `execution.intent.ts`.
- [x] Reporter prints pass and fail. *Verify:* `reporters.intent.ts`.

## M1: v0.1 core

- [x] Discovery/execution split; workers keep registries (ADR 0004). *Verify:* `cli.intent.ts`.
- [x] Worker pool on `worker_threads` and `--pool=processes`. *Verify:* `containment.intent.ts` and `schema.intent.ts` run both pools.
- [x] Isolation `file` and `serial`. *Verify:* `scheduling.intent.ts`.
- [x] NDJSON events and JSON Schema `schema/events.v1.json`. *Verify:* `schema.intent.ts` validates every event of 5 fixture runs with Ajv.
- [x] Reporters `compact` and `tree`, with golden files. *Verify:* `reporters.intent.ts`, `golden/`.
- [x] `list --json`. *Verify:* `cli.intent.ts`.
- [x] Timeouts: in-worker abort signal plus a coordinator hard deadline that replaces a hung worker. *Verify:* `execution.intent.ts`, `containment.intent.ts`.
- [x] Uncaught exceptions, unhandled rejections and worker crashes attributed to intents. *Verify:* `containment.intent.ts`.
- [x] `intent.each` (title and step interpolation), `only`, `skip`, `todo`, tags, `--grep`, `--id`, `.only` guard in CI. *Verify:* `selection.intent.ts`.
- [x] `expect` with structural diffs; `node:assert` and Playwright errors normalized. *Verify:* `expect.intent.ts`, `execution.intent.ts`.
- [x] Safe serializer: limits, `$type`, cycles, redaction, service objects collapsed. *Verify:* `serialize.intent.ts`.
- [x] Config `intended.config.ts` with `defineConfig` and `projects`. *Verify:* `cli.intent.ts` (Config).
- [x] Clean stack locations. *Verify:* `execution.intent.ts` (Failure details).
- [x] README quickstart. *Verify:* `onboarding.intent.ts` runs the README block verbatim.
- [x] Exit codes 0/1/2/3. *Verify:* `cli.intent.ts` (Exit codes).

## M2: v0.2 agent layer

- [x] Run cache `.intended/last-run.json` and `rerun --failed`. *Verify:* `cli.intent.ts` (Reruns).
- [x] Rerun command printed and emitted per failure, and it works when pasted. *Verify:* `cli.intent.ts`.
- [x] `intended spec` (md and text). *Verify:* `reporters.intent.ts`, `onboarding.intent.ts`.
- [x] Reusable steps via `step()`. *Verify:* `types.test-d.ts`, `execution.intent.ts`.
- [x] Environments with `run`, `worker` and `intent` scopes and ordered teardown. *Verify:* `environments.intent.ts`.
- [x] Artifacts via `t.attach` and `artifactPath`. *Verify:* `environments.intent.ts`.
- [x] Output captured per intent (AsyncLocalStorage). *Verify:* `scheduling.intent.ts`, `reporters.intent.ts`.
- [x] `@intendedjs/mcp`: `list_intents`, `run_intents`, `rerun_failed`, `get_failure`, `get_spec`. *Verify:* `packages/mcp/test/mcp.intent.ts` drives the full list → run → diagnose → fix → rerun loop over stdio.
- [x] `intended init` and `init --agents`. *Verify:* `onboarding.intent.ts`.

## M3: v0.3 speed and ergonomics

- [x] `--isolation intent`, `intent.concurrent`, `serial` tag. *Verify:* `scheduling.intent.ts`.
- [x] Duration cache and longest-first dispatch. *Verify:* `scheduling.intent.ts`.
- [x] `--shard i/n`. *Verify:* `selection.intent.ts` (disjoint, complete, balanced).
- [x] `--seed` shuffling, seeded `t.random()`, `createClock()`. *Verify:* `determinism.intent.ts`.
- [x] `--repeat N` flake detection and `--retries N`. *Verify:* `determinism.intent.ts` (seeded coin-flip fixture).
- [x] `--bail`. *Verify:* `cli.intent.ts`.
- [x] `--changed`. *Verify:* `devloop.intent.ts` in a temp git repo.
- [x] `--watch`. *Verify:* `devloop.intent.ts`.
- [x] `junit` reporter. *Verify:* `golden/junit.xml`.
- [x] Benchmark script. *Verify:* `pnpm bench` (results in the README's Benchmarks section).

## M4: v0.4 E2E kit

- [x] `@intendedjs/http` client and `api()` step. *Verify:* `packages/http/test/http.intent.ts`.
- [x] `@intendedjs/playwright`: browser per worker, context per intent, trace, screenshot, aria snapshot and console errors on failure, `session()`. *Verify:* `examples/shop/e2e/*`.
- [x] Demo shop with namespaced data, login, cart, checkout, pro discount. *Verify:* `pnpm e2e`.
- [x] Parallel E2E without data collisions. *Verify:* `examples/shop/e2e/cart/isolation.intent.ts` under `--isolation intent` and the processes pool.
- [x] Seeded failure diagnosable from compact output and `get_failure`. *Verify:* `examples/shop/test/diagnosis.intent.ts`.
- [x] `intended init --e2e`. *Verify:* `onboarding.intent.ts`.

## M5: v0.5 migration and polish

- [x] `@intendedjs/codemod` for `describe/it/test`; `.each` flagged. *Verify:* `packages/codemod/test/codemod.intent.ts` converts a Vitest suite and runs it.
- [x] Mocha migration: hooks to environments and steps, `this.timeout`, shared `this` as per-suite objects, `done`, `xit`/`xdescribe`, CommonJS, Chai diffs. *Verify:* `codemod.intent.ts` runs a CommonJS Mocha + Chai suite under real Mocha, converts it, and gets the same 8 passed / 4 pending under Intended.
- [x] Docs site (`site/`): Astro Starlight, built from the repository Markdown, with sidebar, search and themes. *Verify:* `site/e2e/site.intent.ts` (home page, install tabs and copy, sidebar and contents, search, every page loads with no broken links, 404, theme, overflow at three widths).
- [x] Architecture doc, ADR log, contributing guide, package READMEs. *Verify:* linked from README.
- [x] CI workflow: 3 OS × Node 22 and 24, plus E2E. *Verify:* `.github/workflows/ci.yml` parses. Not yet run on GitHub (see below).
- [x] Publishable build. *Verify:* `pnpm build`, then `pnpm pack` installed into a fresh project runs.

## M6: Closing gaps with established frameworks

- [x] `--coverage` and `--coverage-min`: V8 line coverage from every worker, text table and LCOV, type-only lines excluded. *Verify:* `packages/intended/test/coverage.intent.ts` (both pools, threshold, ndjson keeps stdout clean).
- [x] `t.mock`: per-intent `node:test` mock tracker, restored after cleanups. *Verify:* `packages/intended/test/mocks.intent.ts` (spies, method restore across intents, fake timers, both pools).
- [x] Coverage of files no intent loads, config `coverage.include`/`exclude`, branch and function coverage in the table and LCOV. *Verify:* `coverage.intent.ts`.
- [x] Snapshots: `toMatchSnapshot`, Markdown `.snap.md` files, `-u`, CI guard, obsolete detection, coordinator-only writes. *Verify:* `packages/intended/test/snapshots.intent.ts` (lifecycle, filtered runs, parallel = serial file, format round-trip) and `schema.intent.ts` (`run:end.snapshots`).
- [x] Benchmark against Vitest and Mocha, median of 5 runs. *Verify:* `pnpm bench` and `pnpm bench --work-ms 0 --per-file 100` (results in the README).

## M7: Beyond parity

- [x] `--reporter html[=dir]`: static, offline report with filters, search, diffs, output, screenshots and rerun commands; light and dark. *Verify:* `packages/playwright/test/report.intent.ts` (E2E in Chromium: counts, open failures, escaping, image loads, clipboard, filters, search, keyboard, no overflow at 375 and 1280, contrast) and `reporters.intent.ts` (escaping, artifact copy).
- [x] Reports show only the final attempt's steps and output after retries. *Verify:* `reporters.intent.ts`.
- [x] MCP `get_coverage` and `run_intents({ update_snapshots })`: agents find untested code and close the gap. *Verify:* `packages/mcp/test/mcp.intent.ts` (coverage before and after writing intents).
- [x] `--inspect` / `--inspect-brk`: one process worker with the inspector, serial, no timeouts. *Verify:* `devloop.intent.ts`.
- [x] Review pass fixes: snapshots (carriage returns, names with `#` under filtered `-u`, retried intents), the HTML report never deletes a folder it did not write, codemod (titles with backslashes, repeated suite titles, quoted globs, no overwriting existing intent files). *Verify:* `snapshots.intent.ts`, `reporters.intent.ts`, `codemod.intent.ts`.

## M8: Editor

- [x] VS Code extension: Testing view tree of files, features, intents and steps on their source lines; Run, Debug, Coverage and "Run and update snapshots" profiles; inline failures with diffs; output per intent; load errors in the tree; rediscovery on file changes. *Verify:* `packages/vscode/test/model.intent.ts` (tree, results and LCOV from real CLI output) and `packages/vscode/test/vscode.intent.ts` (drives the extension in VS Code 1.96.0 and stable: discovery, Run All, Coverage, Debug All stopping at a breakpoint inside a step, rediscovery).
- [x] Core support: `list --json` reports where each step and feature is declared; `--reporter ndjson=<file>` streams events as they happen; `intended/package.json` is exported; `--inspect` under VS Code's debugger reuses its auto-attach.

## Next

- [x] Table intents read like any other intent: `intent.each(rows)('title')` chains steps or takes a single-step body, the row is the typed starting context, titles interpolate `$a.b` and `$$`, a typo in `$key` is a load error, and `.only`/`.skip`/`.concurrent` take `.each`. *Verify:* `each.intent.ts`, `types.test-d.ts`.
- [x] Async `feature()` bodies: intents declared after an `await` stay in their feature (async local scope), the loader waits for the body, and a body that throws or never settles is a load error. *Verify:* `promises.intent.ts` (also covers async steps, `resolves`/`rejects`, `when.catching` and top-level await).
- [x] The codemod converts `it.each`/`test.each` tables (array, object and primitive rows, `const` tables in the file, template tables, `%s`/`%#`/`$key` titles) to `intent.each`. *Verify:* `packages/codemod/test/codemod.intent.ts` (the converted tables run and pass).

- [x] `expect` parity with Jest/Vitest: `toContainEqual`; asymmetric matchers (`anything`, `any`, `objectContaining`, `arrayContaining`, `stringContaining`, `stringMatching`, `closeTo`, `expect.not.*`) in every comparison, typed `any` so they fit typed values; diffs replace satisfied matchers with the actual value; `toStrictEqual` checks prototypes, `undefined` properties and holes itself. *Verify:* `expect.intent.ts` (Asymmetric matchers).
- [x] Reusable setup and tests: `steps()` groups of given, when or then steps, each step reporting on its own; intents declared by shared helpers belong to the intent file that calls them. VS Code nests groups with their own status and opens shared code where it is written. *Verify:* `reuse.intent.ts`, `types.test-d.ts`, `packages/vscode/test/model.intent.ts` and the VS Code E2E (`checkout.intent.ts` with `shared/checkout.ts`).
- [x] Inline snapshots: `toMatchInlineSnapshot()` written into the call site by the coordinator (final attempt only), `-u`, CI guard, a call site with conflicting values reported instead of written. *Verify:* `inline-snapshots.intent.ts` (write, check, diff, `-u` in place, CI, retries, tables, literal round-trip at any indentation).
- [x] VS Code continuous run: the Run profile's continuous toggle runs `intended --watch --reporter ndjson`; each rerun is its own test run; turning it off stops the process. `--watch` keeps its status lines off stdout when a machine-readable reporter owns it. *Verify:* `devloop.intent.ts` (pure NDJSON across reruns) and the VS Code E2E (first run, a saved fix reruns only its file, stop).
- [x] Tests grouped by folder: the VS Code tree nests intent files under a node per folder, sorted folders first, and running a folder runs everything under it (the CLI already took folders). The shop's e2e tests live in `e2e/{api,auth,cart,ui}`. *Verify:* `packages/vscode/test/model.intent.ts` (folders) and the VS Code E2E (`auth/login.intent.ts`, folder run).
- [x] Intended explorer in VS Code (its own activity bar container): Features (intents by feature across files, tag filter, run and debug from any row), Steps (each `steps()` group where it is defined, its uses and how each went) and an Inspector (the selected intent or latest failure: steps with times, failure with expected and received or a line diff, context, kept files, rerun command). `list --json` reports where each `steps()` group is defined (`group.defined`). *Verify:* `packages/vscode/test/explorer.intent.ts` (trees, results, Inspector page) and the VS Code E2E (both trees after Run All, a feature run from the explorer, Inspector on selection and latest failure); `reuse.intent.ts` (`group.defined`).
- [x] Intended Pro licensing in VS Code: Ed25519-signed keys (`IPRO1-…`) checked offline, kept in secret storage, with Enter, Status and Remove commands, an `intended.pro` context key and a gate that offers Pro on locked features. `scripts/license.ts` makes the key pair and issues keys. *Verify:* `packages/vscode/test/license.intent.ts` (signing, tampering, expiry, the script) and the VS Code E2E (expired key refused, valid key unlocks, removal).

## M9: Switching from Vitest and Jest

- [x] `t.clock`: async fake timers (`tickAsync`, `nextAsync`, `runAllAsync`, `runOnlyPending`), `setTime`, `advanceWithRealTime`, `node:timers` exports faked too. The codemod converts every `vi`/`jest` timer call to it. *Verify:* `clock.intent.ts`, `packages/codemod/test/mocks.intent.ts`.
- [x] Codemod: `clearAllMocks` becomes `resetCalls()` on each shared spy; `describe.each` and non-table `test.each` become `for` loops; TODO and NOTE lines point into the converted file. *Verify:* `packages/codemod/test/{mocks,each-loop,codemod}.intent.ts`.
- [x] `transformTypes` drops imports used only as types, as tsc does; the codemod turns it on when the project uses enums or parameter properties. *Verify:* `elide-types.intent.ts`, `transform-types.intent.ts`, `codemod.intent.ts`.
- [x] `expect.assertions(n)` and `expect.hasAssertions()`. *Verify:* `expect.intent.ts`.
- [x] A duplicate title made in a loop says to put the index in the title (duplicates stay an error). *Verify:* `cli.intent.ts`.
- [x] `mockImport`: module mocks without a flag, by loading the code under test in a fresh generation (ADR 0006). The codemod converts top-level `vi.mock`/`jest.mock(path, factory)`, `importOriginal`, `vi.importActual` and `jest.requireActual`. *Verify:* `mock-import.intent.ts` (both pools), `packages/codemod/test/module-mocks.intent.ts` (a Vitest suite converted and run).
- [x] `alias` config for import aliases; the codemod copies tsconfig `paths` into it. *Verify:* `alias.intent.ts`, `codemod.intent.ts`.
- [x] Coverage merges V8 ranges, not per-worker summaries: branches taken in different workers (or in a `mockImport` copy of a file) add up as in one worker, and a mock module's URL no longer stops a worker's coverage. *Verify:* `coverage.intent.ts` (two workers, `mockImport` copy).
- [x] Real-world benchmark against the projects' own runners: `radashi` (Vitest) and `ts-pattern` (Jest). *Verify:* `pnpm bench:realworld` (numbers in the README and `docs/why-intended.md`).

## Left to build

Ordered by how many switching projects each one blocks. Each item says what done looks like.

### Runtime

- [x] Intent metrics: `t.metric(name, value)` validates named finite numbers, keeps the last value per name, and preserves final-attempt measurements through both pools, NDJSON, schema v1, HTML, JUnit, MCP and cached failures/flakes. *Verify:* `packages/intended/test/metrics.intent.ts`, `types.test-d.ts`, `packages/mcp/test/mcp.intent.ts`.
- [x] Repeat pass-rate thresholds: `--pass-rate` and config `passRate` validate fractions, compare passing attempts against the attempts that ran (skipped and todo are left out), report counts and thresholds on failure, preserve legacy outcomes without the flag and emit reproducible rerun commands. *Verify:* `packages/intended/test/pass-rate.intent.ts`.
- [x] Named concurrency limits: config `limits` and intent `uses` validate resources, enforce atomic grants, FIFO per resource, across workers and concurrent intents, exclude waiting from deadlines, release after cleanup and recover after crash, timeout and bail. *Verify:* `packages/intended/test/limits.intent.ts` (both pools and all isolation modes).

- [x] JSX and a DOM environment: TypeScript JSX transforms without a bundler, automatic and classic runtimes from tsconfig, user-installed `jsdom`/`happy-dom`, isolated DOM files or intents. [ADR 0007](adr/0007-jsx-and-dom.md). *Verify:* `packages/intended/test/jsx-dom.intent.ts` (React interactions, both DOM implementations and worker pools, isolated imports, custom JSX runtime, original locations, inline snapshots, module mocks and coverage). Vue/Svelte single-file compilation and bundler assets remain outside the runtime.
- [x] The codemod carries a Jest `testEnvironment` or Vitest `test.environment` of `jsdom`/`happy-dom` into `intended.config.ts`; other environments and per-file environment docblocks are TODOs. *Verify:* `packages/codemod/test/config-aliases.intent.ts`.
- [x] Module mocks for CommonJS code under test: generation-scoped native modules and `require` caches, transitive mocks, partial mocks, cycles, callable exports, JSON, native paths and coverage. [ADR 0008](adr/0008-commonjs-module-mocks.md). *Verify:* `commonjs-mocks.intent.ts` and `mock-import.intent.ts` in both pools. CommonJS dynamic `import()`, explicit `createRequire` and `require` of local ESM remain outside the supported mock graph.
- [x] Automock: `automock(realModule)` recursively replaces functions, constructors and accessors with Node spies, preserving constants, cycles and shared references; it also works as a `mockImport` factory. The codemod converts top-level `vi.mock(path)` / `jest.mock(path)` without a factory, including spy configuration. *Verify:* `automock.intent.ts`, `types.test-d.ts` and `packages/codemod/test/module-mocks.intent.ts` (real Vitest fixture before conversion, converted fixtures run under Intended). Manual `__mocks__` discovery and global automocking settings are not implemented.
- [x] Mocks that change per intent: a documented serialized shared-spy pattern changes function behavior without re-importing; a reusable given step creates fresh generations for module state, concurrent intents and removing mocks. Includes migration guidance for `vi`/`jest.doMock`, `resetModules` and `unmock`; codemod TODOs point to these patterns. *Verify:* `changing-mocks.intent.ts` runs both documentation examples verbatim in both pools, including cleanup after failure, concurrency, fresh state and unchanged older generations; `packages/codemod/test/module-mocks.intent.ts` checks the migration guidance.
- [x] Vite/Vitest `resolve.alias` and Jest `moduleNameMapper`: the codemod statically reads supported object/array aliases, exact names and `^prefix/(.*)$` mappings into `alias`, including Node path/URL expressions and Jest `rootDir`. Preserves first-match ordering, tsconfig defaults, existing configs and dry runs; reports unsupported or conflicting mappings as TODOs without executing config code. *Verify:* `packages/codemod/test/config-aliases.intent.ts` runs converted imports in both pools and checks ordering, conflicts, escaping, config forms and unsupported cases.

### Codemod

These are reported as TODOs today (full list in `packages/codemod/README.md`):

- [x] `vi.hoisted`: top-level inline setup runs before factories and project-local imports, preserving destructuring, async callbacks and setup order. Factories can read later hoisted declarations or close over later ordinary bindings. Unsafe eager reads of ordinary bindings remain TODOs with migration guidance. *Verify:* `packages/codemod/test/module-mocks.intent.ts` (real Vitest before conversion, both pools, initialization order and unsupported cases).
- [x] `vi.stubGlobal` / `vi.stubEnv` and their `unstubAllGlobals` / `unstubAllEnvs` calls: become `t.stubGlobal` / `t.stubEnv`, which preserve original descriptors and environment values and restore after hooks, including on failure, with a NOTE that Vitest without `unstubGlobals` / `unstubEnvs` kept them for later tests. Unsafe lifetimes, concurrency, chaining and bundler envs remain TODOs. *Verify:* `packages/codemod/test/stubs.intent.ts` (real Vitest, both pools, hooks and failures, JavaScript/CommonJS, symbols, booleans and unsupported cases).
- [x] `vi.waitFor` / `vi.waitUntil`: generated real-timer polling uses `t.signal`, preserves retry/stop behavior, result values, options, async non-overlap and last-error diagnostics, and bounds callbacks that never settle. Timers and listeners are removed on settlement or abort. Worker-scoped and fake-timer polling remain TODOs. *Verify:* `packages/codemod/test/waits.intent.ts` (real Vitest, both pools, timeout abortion, async deadlines, JavaScript/CommonJS and unsupported cases).
- [x] `mockRestore`, `mockReset` and `resetAllMocks`: the `intended/compat` mock registry clears history and pending once calls, preserve Jest/Vitest implementation differences, and restore own/inherited/symbol method descriptors. Bulk resets cover registered file-local mocks and automocked exports; hooks and failure cleanup retain per-intent isolation. Unknown/external factories and reset return-value chains remain manual. *Verify:* `packages/codemod/test/resets.intent.ts` (real Jest and Vitest, both pools, automocks, TypeScript/CommonJS, descriptors and cleanup after hooks/failures).
- [x] `mock.results`, `mock.instances` and `mock.contexts`: the `intended/compat` registry records incomplete/recursive calls, thrown `undefined`, promise returns and framework-specific constructor/receiver metadata. Standalone implementation/return/resolved/rejected once calls share a FIFO queue across aliases, loops and callbacks; clear preserves it and reset/restore discard it. Unknown/extracted/replaced metadata and creation chains remain TODOs. *Verify:* `packages/codemod/test/mock-metadata.intent.ts` (real Jest/Vitest, both pools, automocks, TypeScript/CommonJS and clear/reset behavior); `mocks.intent.ts` and `module-mocks.intent.ts` check loop and alias queues.
- [x] Mocha `this.skip()` becomes `t.skip()` with skipped status, signal cancellation, blocked remaining steps and cleanup. Test retry setters/getters become runtime `t.retries`, while suite setters preserve evaluation/declaration order through inherited per-intent `{ retries }`. Entered-suite `afterEach` hooks run even when setup skips or fails. Worker/afterEach skip, hook retries and unsupported context/chaining forms remain TODOs. *Verify:* `packages/codemod/test/mocha-control.intent.ts` compares real Mocha with both pools and TypeScript/CommonJS; `runtime-control.intent.ts` checks native skip, callback/concurrent cancellation, budgets, validation, repeats and failure precedence; `types.test-d.ts` checks the API.
- [x] `describe.each` tagged tables and string-valued title expressions become loops around `feature`, with shared static template parsing, nested row bindings, defaults/rest parameters, skip/only, and single evaluation of row cells, title expressions and optional arguments. Titles that rows could share get the row's index, with a NOTE. Invalid tables and unsupported callbacks remain TODOs. *Verify:* `packages/codemod/test/suite-tables.intent.ts` compares real Jest/Vitest with both pools and checks TypeScript/CommonJS, names, own properties, formatting and unsupported forms; `each-loop.intent.ts` retains existing loop behavior.

### Proof

- [x] Real-project migration proof: Cosmiconfig with partial `vi.mock` factories (14 tests), Autosteer with `jest.mock` and `moduleNameMapper` (30 tests, both pools), and Pathe as the third benchmark suite (343 tests). 52 of 53 ts-pattern files run (463 tests); `wildcards` repeats loop titles and is skipped. [Scope and manual steps](real-project-migrations.md). *Verify:* `pnpm check:migrations` and `pnpm bench:realworld --runs 5`; both compare original and converted passing-test counts.
- [x] Npm artifact verification before publication: pack all five packages, install tarballs outside the workspace, compile a strict consumer, run both worker pools, convert a test with the installed codemod, and run a test through both MCP executables. *Verify:* `pnpm check:packages`. [Release checks and remaining prerequisites](releasing.md).
- [ ] A 1.0 with a stable API, after publishing 0.x (see below).

## Needs a human

- [ ] Run the suite on Windows (CI runs locally on macOS; GitHub CI is off). Expect path-related fixes there.
- [x] Create the `Intendedjs` GitHub org and transfer `mchau/intendedjs` to `Intendedjs/intended`.
- [x] Create the `intendedjs` npm org under npm account `mchau01` (the `@intended` scope belongs to someone else).
- [x] Publish 0.1.0 of all five packages to npm (tag `v0.1.0`).
- [x] Publish `intended` 0.1.1 (tag `v0.1.1`): TypeScript files with import/export load under `"type": "commonjs"`, which `npm init -y` writes (0.1.0 fails on a fresh npm project).
- [x] Publish `intended` 0.1.2 (tag `v0.1.2`): `--reporter teamcity` for the JetBrains plugin and TeamCity CI, and rerun commands that keep the run's `--seed`.
- [x] Publish `intended` 0.1.3 (tag `v0.1.3`) and `@intendedjs/playwright` 0.2.0: `t.afterStep`, and browser steps fail on page errors, own-origin 5xx and broken images (`checks`, `allow`). Publish `intended` first; `@intendedjs/playwright` peer-depends on `^0.1.3`.
- [x] Publish `@intendedjs/playwright` 0.2.1: page-check failure lines name the page each problem happened on.
- [x] Publish `@intendedjs/codemod` 0.1.2: node:test test contexts convert to Intended tools instead of being treated as `done` callbacks. 0.1.1 went out through `npm publish`, which kept the source entry points, so it is deprecated; `prepublishOnly` now refuses any client but pnpm.
- [x] Publish `@intendedjs/codemod` 0.1.3: node:test tests that only run subtests convert to a feature of intents.
- [x] Publish `intended` 0.1.4 (tag `v0.1.4`): the event stream tells `--repeat` from `--retries` (`run:start.repeat`), keeps the last attempt's own result (`attemptStatus`), and reports a dead worker on the attempt it died on.
- [ ] Publish the free VS Code extension 0.1.0 to the VS Code Marketplace and Open VSX (see `docs/releasing.md`). Pro follows as an update once its license terms, price and checkout exist; until then `intendedjs.com/pro/` says it is coming.
- [ ] Authenticate the npm CLI as `mchau01`, verify organization publishing access, then publish `0.1.0`: `intended` and `@intendedjs/{mcp,playwright,http,codemod}`.
- [ ] Create the `intendedjs` publisher on the VS Code Marketplace (and Open VSX), then `vsce publish` from `packages/vscode`.
- [x] Register `intendedjs.com` (at Hostinger).
- [ ] Set up `conduct@intendedjs.com` (named in the code of conduct).
- [x] Publish the site to Hostinger (`site/dist/` in `public_html`, SSL on; see `docs/releasing.md`).
- [ ] When the repo is public: enable private vulnerability reporting (SECURITY.md links to it), Dependabot alerts, and branch protection on `main` requiring CI. Restore `.github/dependabot.yml` from commit `10930a3` (removed to keep GitHub quiet while CI runs locally).
- [ ] Record the agent demo; convert a real open-source project as a case study.
- [ ] Trademark check.
