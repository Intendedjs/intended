# Intended - Product Requirements Document

*Draft v0.2 · December 2026 · Open-source JS/TS test framework · npm: `intended` · domain: intendedjs.com · API: `intent`*

## 0. Changes from v0.1 (review summary)

The v0.1 draft was strong on positioning and weak in a few places where the design could not deliver what the goals promised. v0.2 fixes those:

| # | Problem in v0.1 | Change in v0.2 |
| --- | --- | --- |
| 1 | **G1 was not achievable with the proposed API.** `given(...)`, `when(...)` and `then(...)` as separate statements cannot carry an accumulated type from one call to the next. TypeScript has no way to flow a return type into a sibling statement. | The API is a **chained builder**: `intent(title).given(...).when(...).then(...)`. Each call returns a builder typed with the merged context, and step order is enforced by the type system as well as at runtime (§5). |
| 2 | "Any non-object return value is an error" broke the headline example: `account.withdraw(30)` returns a value. | Only **plain objects** merge into the context. Every other value is ignored. The type rule matches the runtime rule (§5.2). |
| 3 | `ctx.cleanup` mixed framework tools into the user's context, so names could collide. | Steps receive `(ctx, t)`. `t` holds the tools: `cleanup`, `signal`, `attach`, `worker`, `namespace`, `random`. The context holds only user data. |
| 4 | Stable IDs used `file::title`, so the same title under two features collided and the ID scheme had no rule for duplicates. `each` IDs included the row index, so reordering rows changed IDs. | IDs are `file::Feature > title`. Duplicates are a discovery error. `each` IDs use a hash of the row values. The index is added only to separate identical rows (§7). |
| 5 | M5 (E2E) was listed after M4, but the text said it comes before M4. | Milestones are renumbered: M4 is the E2E kit and M5 is migration and polish (§12, `docs/ROADMAP.md`). |
| 6 | `given.define` with `$balance` string templates is hard to type. | Reusable steps are values made by `step(title, fn)`. Parameters come from ordinary functions and template literals, so they are fully typed with no template parser (§5.6). |
| 7 | Open question "terse single-step form" was left undecided. | Decided: `intent(title, fn)` is the single-step form. It is what the codemod emits for `it()` blocks (§5.1). |
| 8 | Runtime section called for an esbuild fallback below the type-stripping Node version. | Node 20 reached end of life in April 2026. The minimum is **Node 22.18**, where type stripping is on by default. No loader and no fallback (§11). |
| 9 | Environments with a `run` lifetime had no defined way to reach workers. | `run` environments are listed in config, set up by the coordinator, and their handles must be structured-clone-safe (§16.1). |
| 10 | `flaky` was used in §16 but missing from the status list. | Added `flaky` and the `attempts` field (§7). |
| 11 | Discovery imported files once and execution imported them again. That is wasted work, and ESM caches cannot be cleared in a worker anyway. | Workers keep the registries they built during discovery and run intents from them. With `--isolation intent`, a worker imports a file the first time it needs it (§6.1). |
| 12 | The `expect(page).toHaveText` example implied our `expect` handles async web-first assertions. | `@intendedjs/playwright` re-exports Playwright's own `expect`. The core `expect` stays small and synchronous, except for `resolves`/`rejects` (§16). |
| 13 | "Immutable context" was ambiguous: `account.withdraw` mutates the account. | The context *bag* is frozen and replaced on every merge. Values inside it are not deep-frozen (§5.1). |

## 1. Summary

Intended is a TypeScript-first, ESM-only test framework built on the given/when/then model. State flows between steps through a typed context instead of closure variables. That one decision makes scenarios independent by construction, and independence is what makes safe parallelism, precise reruns and structured machine output possible. The output is designed for two audiences at once: people reading a terminal, and AI agents consuming a stable event stream.

> **Pitch:** Given/when/then tests where state flows through typed context instead of closures, scenarios run in parallel safely, and the output is built for both people and AI agents.

```ts
import { intent, expect } from 'intended'

intent('withdrawing cash')
  .given('an account with $100', () => ({ account: new Account(100) }))
  .when('the user withdraws $30', ({ account }) => account.withdraw(30))
  .then('the balance is $70', ({ account }) => expect(account.balance).toBe(70))
  .and('a receipt is issued', ({ account }) => expect(account.receipts).toHaveLength(1))
```

## 2. Problem and positioning

**Problems with today's frameworks**

1. **Shared mutable state.** The Mocha/Jest pattern of `let x; beforeEach(() => { x = ... })` couples tests through closures. It blocks safe concurrency inside a file and causes order-dependent failures.
2. **Output is built for humans only.** Failures are ANSI-colored text, with no stable schema, no stable test IDs and no discovery API. Agents scrape terminals, spend tokens on noise and rerun entire suites to check one failure.
3. **Given/when/then is split across files.** Cucumber-style tools keep the `.feature` text apart from the step definitions, which hurts refactoring, typing and navigation.

**Competitive landscape:** Vitest, Jest, `node:test`, Mocha, Playwright Test and Cucumber-family tools (including jest-cucumber variants). Intended does not try to out-feature them. It competes on three narrow points: typed context-threaded GWT in plain code, scenario-level scheduling, and an agent-native interface.

## 3. Goals and non-goals

**Goals**

- G1. A GWT API where the TypeScript compiler infers the accumulated context type at each step, with no annotations.
- G2. Parallel execution at scenario granularity, with a safe default and an opt-in path to full concurrency.
- G3. A versioned NDJSON event stream as the primary output. Every reporter, including the human one, consumes that stream.
- G4. Discovery without execution (`list --json`), stable test IDs, and one-command targeted reruns.
- G5. An MCP server so agents can list, run, rerun and inspect failures directly.
- G6. Zero-config start: a `.intent.ts` file runs with no build step and no config file.
- G7. A polished portfolio artifact: clean architecture, tests written in Intended itself, benchmarks, docs and examples.

**Non-goals for v0.x**

- Mocha/Jest API compatibility. A best-effort codemod covers migration (§12, M5).
- A browser engine, a browser runner of its own, or component testing. E2E is supported through Playwright as a library (§16).
- A custom mocking library. `t.mock` exposes Node's own `node:test` mock tracker per intent, restored automatically. (Snapshots moved into scope in M6: `toMatchSnapshot` with Markdown snapshot files, and `toMatchInlineSnapshot` written into the test file.)
- A custom coverage engine. `--coverage` collects V8's own precise coverage from each worker (through `node:inspector`) and only maps it to lines and LCOV.
- Gherkin `.feature` parsing. Possible later as an optional adapter.
- CommonJS, and any Node version without default type stripping.
- Global patching of timers or `Math.random`. Determinism helpers are injected values, not monkey patches.

## 4. Users

- **Primary: application and library developers** who want readable behavior-style tests and fast, deterministic runs.
- **Primary: AI coding agents** (Claude Code, Codex and similar) that write and run tests in a loop and need compact, structured, rerunnable output.
- **Secondary: reviewers and PMs** who read the generated spec (scenario titles) to confirm behavior.

**Key user journeys (each one is covered by an E2E test in the repo)**

1. A developer writes a first `.intent.ts` file and runs `npx intended` with no config. It works.
2. A test fails. The developer or agent reads the compact report, copies the printed rerun command, fixes the code and reruns only that intent.
3. An agent calls `list_intents`, `run_intents`, `get_failure` and `rerun_failed` over MCP and never parses terminal text.
4. A team runs a Playwright E2E suite in parallel. Scenarios do not collide on data, and a failure carries a trace and an accessibility snapshot.

## 5. Core concepts and API

### 5.1 Terms

- **Intent**: one scenario, declared with `intent(title)` and built by chaining steps. It is the unit of scheduling, isolation and reporting.
- **Step**: `given`, `when` or `then`, each with a human-readable title and a function `(ctx, t) => value`.
- **Context (`ctx`)**: a frozen object accumulated across steps. A step may return a plain object, which is shallow-merged into a *new* frozen context for later steps. The bag is immutable. The values in it are not deep-frozen, so `account.withdraw()` still mutates the account.
- **Tools (`t`)**: framework services for the running intent: `cleanup(fn)`, `signal` (aborted on timeout), `attach(name, path)`, `worker` (`{ index, port }`), `namespace` (a unique string per intent attempt), `random()` (seeded) and `id`.
- **Feature**: optional grouping, `feature('Account', () => { intent(...) })`. Features are labels only, and they become part of the ID. There is no nested hook scope. The body may be `async` (to load rows or data before declaring); the file finishes loading when it settles, bounded by the intent timeout, and a rejection is a load error for the file.
- **Single-step form**: `intent('adds numbers', () => expect(add(1, 2)).toBe(3))`. It is reported as one `then` step with the intent's title. Use it for pure functions where GWT would be ceremony.

### 5.2 Step semantics

| Rule | Behavior |
| --- | --- |
| Order | `given*` then `when*` then `then*`. Each group is optional. A `given` after a `when` or `then`, or a `when` after a `then`, is a type error and a declaration-time error. |
| `and` / `but` | Continue the previous step kind. Reports show them as "and" / "but". |
| Return value | A plain object (prototype `Object.prototype` or `null`) is merged into the context. Anything else, including `undefined`, numbers and class instances, is ignored. At the type level, a return type merges if it extends `Record<string, unknown>`, which is true for object literals and false for class instances. The two rules agree. |
| `then` return | Ignored. `then` steps cannot change the context, so they can run independently. |
| `given` / `when` failure | The intent fails, the remaining steps are marked `blocked`, and cleanups still run. |
| `then` failure | **Soft.** Every remaining `then` step still runs, so one run reports every broken outcome. |
| Expected errors | `.when.catching(title, fn)` stores `{ error }` in the context instead of failing. If `fn` does not throw, the step fails with "expected an error". |
| Cleanup | `t.cleanup(fn)` registers teardown. Context values that implement `Symbol.asyncDispose` or `Symbol.dispose` are disposed automatically. Cleanups run in LIFO order, always, even after failure or timeout. A cleanup receives `{ status }` so it can keep artifacts on failure. Disposable values a step returns are disposed after the cleanups that step registered, because those cleanups may still need them. Cleanup errors fail the intent but never stop other cleanups. |
| Timeouts | Per-intent default is 5s (config `timeout`, CLI `--timeout`, or `intent(title, { timeout })`). A step-level override is the third argument to a step. On timeout, `t.signal` aborts and the status is `timeout`. The coordinator enforces a hard deadline (2 × timeout + 2s, which leaves room for cleanup) by replacing the worker. |

### 5.3 Typing

`intent(title)` returns `Intent<{}, 'start'>`. Each step method returns `Intent<Merge<C, R>, Phase>`, where `R` is the step's awaited return type. The type-level suite (`expect-type`, run by `tsc --noEmit`) covers: inference across at least five steps, override of an existing key, async steps, ignored non-object returns, `when.catching` adding `error: unknown`, reusable steps requiring context, and step order errors (`@ts-expect-error`). Known asymmetry (ADR 0002): a plain object whose declared type is an `interface` merges at runtime but not in the types, so the docs tell users to return object literals.

### 5.4 Parameterized intents

```ts
intent
  .each([
    { balance: 100, amount: 30, expected: 70 },
    { balance: 50, amount: 50, expected: 0 },
  ])('withdraw $amount from $balance')
  .given('an account', ({ balance }) => ({ account: new Account(balance) }))
  .when('withdrawing', ({ account, amount }) => account.withdraw(amount))
  .then('the balance is $expected', ({ account, expected }) => expect(account.balance).toBe(expected))

// One check per row:
intent.each([{ a: 1, b: 2, sum: 3 }])('adding $a and $b', ({ a, b, sum }) => expect(a + b).toBe(sum))
```

`intent.each(rows)` takes the same forms as `intent()` (chain, single step, options) and works on `.only`, `.skip` and `.concurrent`. The row is the intent's starting context, fully typed; a row that is not a plain object arrives as `{ value }`. `$key`, `$a.b` and `$index` in the intent and step titles are replaced by row values, `$$` is a literal `$`, and a `$key` the row lacks is a load error (a `$` followed by a digit, like `$5`, is left alone). Each row is its own intent. Its ID is `file::<interpolated title> [<hash of row>]`. When a row has to shape the steps themselves (an environment per viewport, a fixture per row), a `for` loop over `intent()` is the plain answer.

### 5.5 Selection and metadata

`intent.only`, `intent.skip`, `intent.todo`, `intent.concurrent`, and options `intent(title, { tags: ['slow', 'db'], timeout })`. The tag `serial` means "never run alongside anything else". Discovery is a separate phase, so `.only` works correctly in parallel runs, which Mocha's parallel mode cannot do. `.only` in CI (`CI=true`) is an error unless `--allow-only` is set, so it never slips through.

### 5.6 Reusable steps

```ts
import { step } from 'intended'

export const anAccount = (balance: number) =>
  step(`an account with $${balance}`, () => ({ account: new Account(balance) }))

export const deposit = (amount: number) =>
  step(`deposit $${amount}`, ({ account }: { account: Account }) => account.deposit(amount))

intent('deposits add up').given(anAccount(10)).when(deposit(5)).then(...)
```

A step value carries its title and function. Its context parameter type is a *requirement*: `.when(deposit(5))` without an `account` in context is a type error.

Several steps reuse as a group, written like an intent. A group holds one kind of step, so setup goes in `.given()`, actions in `.when()` and checks in `.then()`:

```ts
import { steps, type IntentStart } from 'intended'

export const aFundedCustomer = steps('a funded customer', (it) =>
  it.given('a customer', () => ({ customer: aCustomer() })).and(anAccount(10)).and(deposit(5)))

export const aHealthyAccount = steps('a healthy account', (it: IntentStart<{ account: Account }>) =>
  it.then('the balance is positive', ...).and('nothing is overdrawn', ...))

intent('a deposit is kept').given(aFundedCustomer).when(deposit(5)).then(aHealthyAccount)
```

Each step of a group runs and reports on its own. `list --json` marks the steps with the group's title and where it was added, and gives each step the location where it is written, so editors nest the group and open the shared file.

Whole intents are reused through plain functions that declare them (`export const accountRules = (kind) => { intent(...) }`). An intent belongs to the intent file being loaded when it is declared, so a shared helper called from two files gives each file its own intent, ID and results, while its locations point at the shared code.

### 5.7 Files and naming

Default glob: `**/*.intent.{ts,mts,js,mjs}`, excluding `node_modules`, `dist` and `.intended`. Test files only use explicit imports from `intended`. There are no globals.

## 6. Execution model

### 6.1 Two phases

1. **Discovery.** The coordinator hands files to workers. A worker imports each file with the collector installed. Declaring an intent records its metadata, step titles, tags and source location, but runs no step functions. Each worker returns a serializable *intent tree* and **keeps the registry** for execution. The coordinator merges the trees and applies filters in this order: `.only`, `--grep`, `--tag`/`--exclude-tag`, explicit IDs, `--changed`, `--failed`, shard N of M.
2. **Execution.** The coordinator schedules the surviving intents across the pool and streams events.

This split is what makes `.only`, exact counts, sharding and `list --json` correct. `list` stops after phase 1.

### 6.2 Scheduling and isolation

- The unit of scheduling is the intent. The unit of dispatch is a *batch* of intents sent to one worker.
- Default pool: `worker_threads`, `availableParallelism() - 1` (minimum 1). `--pool=processes` uses `child_process.fork` for hard isolation (native addons, `process.exit`, global patching).
- **Isolation policy** (`--isolation`):
  - `file` (default): one batch per file. The intents of a file run on one worker, serially, in declaration order. Module-level state in a file behaves as people expect.
  - `intent`: one batch per intent, on any worker. Gives the most parallelism and the best load balancing, and requires that intents do not rely on module-level mutation.
  - `serial`: one worker, everything in order. For debugging.
- `intent.concurrent` intents in the same batch run together with `Promise.all` (limit `--max-concurrency`, default 5).
- Intents tagged `serial` run last, on their own, with nothing else in flight.
- **Duration-aware scheduling:** batches are dispatched longest first, using durations recorded in `.intended/durations.json`. Unknown durations count as the median.
- **Seeded order:** `--seed N` shuffles batch order and the order of intents inside each file. Each run reports its seed so a failing order can be replayed.

### 6.3 Failure containment

- The coordinator enforces each intent's deadline. A hung worker is terminated and replaced, the in-flight intent is reported as `timeout`, and the rest of its batch is requeued.
- An uncaught exception or unhandled rejection in a worker fails the intent that is running. If several concurrent intents are running, all of them fail and the error is flagged `ambiguous: true`.
- A worker that exits unexpectedly marks its in-flight intents as `crashed`. The run continues on a replacement worker.
- `--bail [n]` stops scheduling after n failures (default 1). Each worker also enforces it locally, so a single worker bails deterministically. Intents that never ran are not reported.

## 7. Event stream and reporters

Every run produces an NDJSON stream with a versioned schema, published as JSON Schema at `intended/schema/events.v1.json`. Reporters receive results only through this stream.

```json
{"v":1,"type":"run:start","runId":"r_m3k2","total":42,"workers":7,"seed":null,"isolation":"file","time":"2026-12-07T10:00:00.000Z"}
{"v":1,"type":"intent:start","id":"test/account.intent.ts::withdrawing cash","title":"withdrawing cash","file":"test/account.intent.ts","worker":2,"attempt":1}
{"v":1,"type":"step:end","id":"test/account.intent.ts::withdrawing cash","index":2,"kind":"then","keyword":"then","title":"the balance is $70","status":"failed","durationMs":1,"error":{"message":"expected 100 to be 70","expected":"70","actual":"100","diff":"- 70\n+ 100","loc":"test/account.intent.ts:14:5"}}
{"v":1,"type":"intent:end","id":"test/account.intent.ts::withdrawing cash","status":"failed","durationMs":4,"attempt":1,"context":{"account":{"$type":"Account","balance":100}},"artifacts":[],"rerun":"intended run --id 'test/account.intent.ts::withdrawing cash'"}
{"v":1,"type":"run:end","status":"failed","total":42,"passed":41,"failed":1,"skipped":0,"todo":0,"flaky":0,"durationMs":812}
```

**Rules**

- Event types: `run:start`, `intent:start`, `step:end`, `intent:end`, `log`, `run:end`, plus `run:error` for config and discovery errors.
- Statuses: `passed`, `failed`, `skipped`, `todo`, `blocked`, `timeout`, `crashed`, `flaky` (passed on retry, or mixed outcomes under `--repeat`).
- Events are append-only and every event carries `v`. A breaking change bumps `v`.
- Context snapshots come from a safe serializer: depth 4, 30 keys per object, 50 array items, strings cut at 200 characters, cycles marked `[Circular]`, class instances tagged with `$type`. Keys that look like secrets (`password`, `secret`, `token`, `apiKey`, `authorization`, `cookie`) are redacted by default. A `redact(key, value)` hook in config adds rules.
- Stable IDs: `<relative file>::<feature path > ><intent title>`. IDs survive reordering and unrelated edits.
- `expected` and `actual` are pre-formatted strings, so any consumer can show them without the serializer.
- Test output (`console.*`, `process.stdout`) becomes `log` events attributed to the right intent through `AsyncLocalStorage`, even for concurrent intents. Compact output shows it only for failing intents. Raw output from child-process workers goes to stderr, so it can never corrupt a protocol on stdout (NDJSON, MCP).

**Built-in reporters**

| Reporter | Purpose |
| --- | --- |
| `tree` (default, TTY) | Colored GWT tree grouped by file, live progress line, failures expanded at the end. Honors `NO_COLOR`. |
| `compact` (default in non-TTY / CI) | One summary line on green. On failure, only failing intents, with the steps, the failing step's diff, bounded context and an exact rerun command. Token-efficient by design. |
| `ndjson` | The raw event stream, to stdout or `--output file`. |
| `junit` | CI compatibility. |
| `spec` | Markdown or text living documentation from the intent tree, produced by `intended spec` from discovery alone (not a stream reporter). |

Several reporters can run at once: `--reporter compact --reporter junit=reports/junit.xml`.

Example `compact` failure:

```
✗ withdrawing cash  test/account.intent.ts:12
  ✓ given an account with $100
  ✓ when the user withdraws $30
  ✗ then the balance is $70
      expected 100 to be 70
      - 70
      + 100
      at test/account.intent.ts:14:5
  ✓ and a receipt is issued
  context: { account: Account { balance: 100, receipts: [] } }
  rerun: intended run --id 'test/account.intent.ts::withdrawing cash'

1 failed, 41 passed (42) in 812ms
```

## 8. CLI

```
intended [run] [files...] [filters]   # run (default command)
intended list [--json]                 # discovery only, no execution
intended rerun --failed                # rerun last run's failures (run cache)
intended spec [--format md|text]       # living spec from titles
intended mcp                           # start the MCP server on stdio (needs @intendedjs/mcp)
intended init [--e2e] [--agents]       # scaffold config, an example intent, agent guidance
```

Flags: `--reporter`, `--isolation`, `--pool`, `--workers`, `--shard 2/4`, `--tag`, `--exclude-tag`, `--grep`, `--id`, `--bail`, `--timeout`, `--retries`, `--repeat`, `--seed`, `--watch`, `--changed [ref]`, `--allow-only`, `--max-concurrency`, `--output`.

Exit codes: `0` passed, `1` failures, `2` usage or config error, `3` no intents matched (unless `--pass-with-no-intents`).

Config lives in `intended.config.ts`, typed by `defineConfig`. Defaults are good enough that a project needs no config file. Precedence: CLI flags, then config, then defaults.

## 9. AI-native features

1. **Machine-first output**, described in §7, with a published JSON Schema.
2. **Discovery API**: `list --json` returns the full intent tree (IDs, titles, steps, tags, file locations) without running anything, so an agent can see what is covered before it runs or writes a test.
3. **Targeted reruns**: every failure prints and emits an exact rerun command and ID. `rerun --failed` reads `.intended/last-run.json`.
4. **Compact failures**: the failing step, expected/actual, a diff, a bounded context snapshot and the source location. Stack frames from `node_modules`, `node:` internals and the framework are removed.
5. **MCP server** (`@intendedjs/mcp`, stdio) with tools:
   - `list_intents({ grep?, tags?, files? })`
   - `run_intents({ ids?, grep?, tags?, files? })` returns compact text plus structured results
   - `rerun_failed()`
   - `get_failure({ id })` with full context, diff, a source excerpt around the failing line, and artifacts (small text artifacts such as accessibility snapshots are inlined)
   - `get_spec({ grep? })`
6. **Agent guidance**: `intended init --agents` writes an `AGENTS.md` section and a `.claude/skills/intended/SKILL.md` describing how to write intents (title conventions, context threading, no shared closures, the rerun loop).
7. **Determinism**: `--seed`, seeded `t.random()`, an injectable manual clock (`createClock()`), and `--repeat N`, which reports intents with mixed outcomes as `flaky`.

## 10. Assertions

A small, dependency-free `expect`:

- Matchers: `toBe`, `toEqual`, `toStrictEqual`, `toContain`, `toHaveLength`, `toHaveProperty`, `toMatch`, `toMatchObject`, `toThrow`, `toBeInstanceOf`, `toBeTruthy`, `toBeFalsy`, `toBeNull`, `toBeUndefined`, `toBeDefined`, `toBeCloseTo`, `toBeGreaterThan(OrEqual)`, `toBeLessThan(OrEqual)`, `.not`, and `.resolves` / `.rejects`.
- Structural, line-based diffs of the formatted values. Diff quality is the main bar for the library.
- `AssertionError` exposes `expected`, `actual` and `diff`, which flow into the event stream.

Any thrown error fails a step, so `node:assert`, Chai and similar libraries work unchanged (`node:assert` errors also get diffs). Soft assertions across `then` steps come from the framework, not the assertion library.

## 11. Technical decisions

| Area | Decision |
| --- | --- |
| Language | TypeScript, ESM only, strict mode, erasable syntax only (`erasableSyntaxOnly`) so the framework's own sources run unbuilt |
| Runtime | Node.js 22.18+ and 24+, where type stripping is on by default. Test files must use erasable syntax (no `enum`, no parameter properties). |
| Packages | pnpm monorepo: `intended` (core, CLI, reporters), `@intendedjs/mcp`, `@intendedjs/playwright`, `@intendedjs/http`, `@intendedjs/codemod` |
| Dependencies | Core has **zero required runtime dependencies**. JSX uses an optional TypeScript peer ([ADR 0007](docs/adr/0007-jsx-and-dom.md)). Uses `node:util` `parseArgs`, `fs.glob`, `worker_threads`, `child_process`. |
| Build | `tsc` with `rewriteRelativeImportExtensions` to `dist/` for publishing. In the repo, packages run from `src/` through `exports` and `publishConfig` swaps in `dist/`. |
| Self-hosting | The framework's own tests are written in Intended. Runner behavior is tested by running the CLI against fixture projects and asserting on the NDJSON stream. |
| Quality gates | Type tests for context inference, golden-file tests for reporters, JSON Schema validation of every event the suite produces, lint via `tsc --noEmit` |
| License | MIT |
| Versioning | Semver. Pre-1.0 minors may break. The event schema `v` is versioned separately. |

## 12. Milestones

The detailed, checkable roadmap is in `docs/ROADMAP.md`. Summary:

| Milestone | Scope | Exit criteria |
| --- | --- | --- |
| **M0: Skeleton** | Monorepo, builder DSL with context inference, type tests, serial in-process runner, minimal reporter | One passing and one failing intent reported; types infer across 3+ steps |
| **M1: v0.1 core** | Discovery/execution split, worker pool (threads and processes), isolation `file`/`serial`, NDJSON + JSON Schema, `compact` + `tree`, `list --json`, soft `then`, cleanup, timeouts, `each`, `only/skip/todo/tags`, `expect` with diffs, config | Framework's own tests run on Intended; README quickstart works |
| **M2: v0.2 agent layer** | Run cache, `rerun --failed`, MCP server, `spec` reporter, `init` with agent guidance, environments, artifacts, reusable steps | An agent can drive list → run → get_failure → rerun end to end |
| **M3: v0.3 speed and ergonomics** | `--isolation intent`, `concurrent`, `serial` tag, duration-aware scheduling, sharding, `--watch`, `--changed`, `--repeat`, `--retries`, `--seed`, clock/random helpers, `junit`, benchmarks | Benchmarks run; flake detector catches a seeded flaky example |
| **M4: v0.4 E2E kit** | `@intendedjs/playwright`, `@intendedjs/http`, accessibility snapshot on failure, `init --e2e`, demo shop app | Demo login and checkout flows run in parallel with no data collisions; traces attached to failures; seeded failure diagnosable via compact output and `get_failure` |
| **M5: v0.5 migration and polish** | Codemod from `describe/it`, docs site, example repos, architecture doc, ADRs, contributing guide | A Mocha/Jest-style suite converts and passes |
| **v1.0** | Schema and API freeze | Two months without a breaking change request in real use; docs complete |

## 13. Risks and open questions

1. **Default isolation.** `file` is safe but leaves speed on the table. *Plan:* keep `file`, and decide after M3 benchmarks.
2. **Context ergonomics.** Resolved for trivial tests by the single-step form. Still to watch: long chains in big E2E flows. Reusable steps are the mitigation.
3. **Context serialization.** Bounded by the safe serializer and redaction (§7). Playwright `Page` objects are summarized by `$type` and depth limits.
4. **TypeScript inference limits.** `Merge` uses a flattening `Simplify` type, and the type tests cover 10-step chains. Error messages for a missing context key must name the key.
5. **Worker thread caveats.** `--pool=processes` is tested in the same suite as threads. E2E projects default to processes.
6. **Name and brand.** Confirm the `intendedjs` org, the domain and software-class trademarks before investing in branding.
7. **Adoption reality.** The market is crowded. Success means a demonstrably better agent experience and a clean codebase, not displacing Vitest.
8. **TypeScript 7.** The native compiler has no stable JS API yet. The codemod pins TypeScript 5.9's compiler API until it does.

## 14. Success criteria

- **Technical:** the self-hosted suite passes in CI on three OS targets and two Node versions. Every event the suite produces validates against the JSON Schema.
- **Performance:** a benchmark script compares Intended (file and intent isolation, both pools) with `node:test`, Vitest and Mocha on the same synthetic suite, reporting the median of several runs.
- **Agent experience:** a reproducible demo where an agent fixes a seeded failure using only MCP tools, with output size measured against a mainstream runner.
- **Craft:** README, architecture doc, ADR log and contributing guide.
- **Community (nice to have):** external issues and PRs, a launch post, one external project using it.

## 15. Immediate next steps

1. Register `intendedjs.com`, create the `intendedjs` GitHub org and publish an npm `0.0.0` placeholder. (Needs a human.)
2. Follow `docs/ROADMAP.md` from M0.

## 16. End-to-end testing

Intended does not ship a browser engine. It makes E2E easy by using Playwright as a library and by solving the parts E2E suites usually struggle with: environment setup, isolation between parallel scenarios, and diagnosing failures. Context threading fits E2E well: `given` steps create the browser, the user and the session, and later steps receive them typed.

```ts
import { intent } from 'intended'
import { browser, expect } from '@intendedjs/playwright'
import { app, aUser, loggedIn } from './support.ts'

intent('checkout')
  .given(app)                       // { app: { url } }, run-scoped dev server
  .and(browser())                   // { page, context }, fresh context per intent
  .and(aUser({ plan: 'pro' }))      // seeds data in this intent's namespace, returns { user }
  .and(loggedIn())                  // session cached per worker
  .when('the user buys the cart', ({ page }) => page.getByRole('button', { name: 'Buy' }).click())
  .then('the order is confirmed', ({ page }) => expect(page.getByRole('status')).toHaveText('Order confirmed'))
```

### 16.1 Environments

`defineEnvironment(name, { scope, setup, teardown })` returns a reusable step that merges `{ [name]: handle }` into the context.

| Scope | Set up | Torn down | Handle |
| --- | --- | --- | --- |
| `run` | Once, by the coordinator, before workers start. Must be listed in `config.environments`. | After the run | Must be structured-clone-safe (for example `{ url }`) |
| `worker` | Lazily, the first time an intent on that worker uses it | When the worker shuts down | Any value |
| `intent` | When the step runs | As a cleanup of that intent | Any value |

### 16.2 E2E features

| Feature | What it does | Target |
| --- | --- | --- |
| Scoped environments | §16.1 | M2 |
| Artifacts in the event stream | `t.attach(name, path)`. Artifacts appear on `intent:end` and in `get_failure`. | M2 |
| Isolation helpers | `t.worker.index`, `t.worker.port` (base port + index × 10), `t.namespace` (unique per intent attempt) | M3 |
| Retries with evidence | `--retries N`. Fail-then-pass is reported as `flaky`, with the first attempt's artifacts kept. | M3 |
| `@intendedjs/playwright` | One browser per worker, a fresh context per intent, tracing on and kept on failure, screenshot, accessibility snapshot and console errors on failure, `browser()`, `session()` for cached logins, re-exported `expect` (`toMatchAriaSnapshot` needs Playwright's runner, so compare `locator.ariaSnapshot()` with the core `expect`) | M4 |
| `@intendedjs/http` | A small typed request client and an `api(baseURL)` step for service-level tests | M4 |
| `intended init --e2e` | Scaffolds config with a dev-server environment, an example flow and a CI workflow with sharding and artifact upload | M4 |

**Positioning.** Playwright's test runner is already strong, so Intended does not compete on browser features. The difference is GWT structure with typed context, plus agent-native output: stable IDs, compact failures, traces attached to events, and an MCP server so an agent can run one flow and read its diagnosis.

**Risks.** Teardown order across lifetimes is the hardest design problem: intent cleanups run before worker teardown, and worker teardown runs before run teardown. E2E projects use `--pool=processes` until threads are verified with Playwright.

## 17. Future features backlog

Deferred items, kept so nothing from planning is lost.

| Area | Feature | Why it matters | Target |
| --- | --- | --- | --- |
| Core API | Intent drift check: an agent compares intents with a code change to judge whether the change violates a declared intent | Uses the "intent" idea as an AI feature | Idea |
| Execution | Flip default isolation to `intent` if benchmarks show it is safe | Maximum parallelism by default | After M3 |
| Execution | Per-worker database cloning from a template | Safe parallel integration tests | After M4 |
| Dev loop | Coverage through V8 (shipped in M6: `--coverage`, `--coverage-min`, LCOV) | Standard coverage without an engine | Done |
| Reporters | HTML report from NDJSON | Sharing results | Later |
| Assertions | Larger matcher set, optional snapshots and mocking helpers | Convenience | Later |
| Migration | Mocha-compat shim, Gherkin `.feature` adapter | Porting | Only on demand |
| Ecosystem | Real open-source project converted as a case study | Proof for the portfolio | After M5 |
| Ecosystem | README badge tied to the agent-readable report | Marketing hook | Idea |
| Ecosystem | Launch post and Show HN with the agent demo and measured token savings | Visibility | After M5 |
