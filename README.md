<h1>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="site/src/assets/wordmark-dark.svg">
    <img alt="Intended" src="site/src/assets/wordmark-light.svg" height="56">
  </picture>
</h1>

[![npm](https://img.shields.io/npm/v/intended)](https://www.npmjs.com/package/intended)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE)

> **Status: pre-release.** The API may change before 1.0. Feedback and bug reports are very welcome.

Given/when/then tests where state flows through typed context instead of closures, scenarios run in parallel safely, and the output is built for both people and AI agents.

- **Typed context.** Each step returns what it creates, and later steps receive it, fully typed, with no annotations.
- **Safe parallelism.** No shared closures means scenarios are independent by construction. Run them across worker threads or processes.
- **Agent-native output.** A versioned NDJSON event stream, stable IDs, compact failures with exact rerun commands, `list --json` discovery and an MCP server.
- **Zero config.** Node 22.18+ runs `.intent.ts` files directly. No build step, no required runtime dependencies. [JSX component tests](docs/configuration.md#jsx-and-dom-component-tests) use an optional TypeScript peer.

## 60-second quickstart

```sh
npm i -D intended
```

Create `test/account.intent.ts`:

<!-- quickstart:start -->
```ts
import { intent, expect } from 'intended'

class Account {
  balance: number
  constructor(balance: number) {
    this.balance = balance
  }
  withdraw(amount: number) {
    if (amount > this.balance) throw new Error('insufficient funds')
    this.balance -= amount
  }
}

intent('withdrawing cash')
  .given('an account with $100', () => ({ account: new Account(100) }))
  .when('the user withdraws $30', ({ account }) => account.withdraw(30))
  .then('the balance is $70', ({ account }) => expect(account.balance).toBe(70))

intent('overdrawing is refused')
  .given('an account with $10', () => ({ account: new Account(10) }))
  .when.catching('the user withdraws $30', ({ account }) => account.withdraw(30))
  .then('the withdrawal fails', ({ error }) => expect(error).toBeInstanceOf(Error))
  .and('the balance is unchanged', ({ account }) => expect(account.balance).toBe(10))
```
<!-- quickstart:end -->

Run it:

```sh
npx intended
```

When something fails, you get exactly what you need to fix it:

```
✗ withdrawing cash  test/account.intent.ts:15:1
  ✓ given an account with $100
  ✓ when the user withdraws $30
  ✗ then the balance is $70
      expected 100 to be 70
      at test/account.intent.ts:18:59
  context: { account: Account { balance: 100 } }
  rerun: intended run --id 'test/account.intent.ts::withdrawing cash'

1 failed, 1 passed (2) in 212ms
```

## Writing intents

```ts
import { intent, feature, step, expect } from 'intended'

feature('Checkout', () => {
  intent('a discount code lowers the total', { tags: ['pricing'], timeout: 2_000 })
    .given('a cart with $50 of items', () => ({ cart: new Cart([{ price: 50 }]) }))
    .and('a 10% code', () => ({ code: 'SAVE10' }))
    .when('the code is applied', ({ cart, code }) => cart.apply(code))
    .then('the total is $45', ({ cart }) => expect(cart.total).toBe(45))
    .and('the code is listed', ({ cart }) => expect(cart.codes).toContain('SAVE10'))
})
```

| Rule | Behavior |
| --- | --- |
| Context | A `given`/`when` step that returns an **object literal** merges it into the context. Other return values are ignored. |
| Order | `given*` → `when*` → `then*`, enforced by the types and at runtime. `and`/`but` continue the previous kind. |
| `then` | Soft: every `then` runs, so one run shows every broken outcome. |
| Failures | A failing `given`/`when` blocks the remaining steps. |
| Errors you expect | `.when.catching(title, fn)` puts `error` in the context. |
| Tools | Steps get `(ctx, t)`. `t.cleanup(fn)`, `t.signal`, `t.attach(name, path)`, `t.namespace`, `t.worker`, `t.random()`, `t.mock`, `t.clock`. |
| Single step | `intent('adds', () => expect(add(1, 2)).toBe(3))` for pure checks. |
| Table | `intent.each(rows)('adds $a and $b', ({ a, b, sum }) => expect(a + b).toBe(sum))`, or chain steps: `intent.each(rows)('withdraw $amount').given(...)` |
| Assertions | `expect` has the Jest/Vitest matchers (`toEqual`, `toStrictEqual`, `toMatchObject`, `toContain`, `toContainEqual`, `toHaveProperty`, `toThrow`, number comparisons, ...) and asymmetric matchers inside any compared value: `expect(user).toEqual({ id: expect.any(Number), tags: expect.arrayContaining(['admin']) })`. Also `anything`, `objectContaining`, `stringContaining`, `stringMatching`, `closeTo` and `expect.not.*`. Diffs only mark what really differs. |
| Promises | Any step or single-step body can be `async` or return a promise. `await expect(p).resolves.toBe(x)` / `.rejects.toThrow()`. A step that never settles times out. Load data with top-level `await`, or in an `async` feature body: `feature('users', async () => { intent.each(await loadUsers())(...) })`. |
| Selection | `intent.only`, `intent.skip`, `intent.todo`, `intent.concurrent`, `{ tags }` |
| Reuse | One step: `const anAccount = (n: number) => step(\`an account with $${n}\`, () => ({ account: new Account(n) }))`. A group: `const aShopper = steps('a shopper', (it) => it.given(aUser()).and(loggedIn()))`, then `.given(aShopper)`; check groups go in `.then()`. Whole intents: a function that declares them, called from each intent file; each file gets its own copy and ID. |

> **Typing tip.** To add a value to the context, return an object literal: `async () => ({ user: await createUser() })`. A function whose declared return type is an `interface` is merged at runtime but not in the types, because TypeScript cannot tell interfaces from class instances.

### Mocks and fake timers

`t.mock` is Node's built-in mock tracker (`node:test`), private to the intent. `t.clock` adds async fake timers on top of that tracker. Both are restored when the intent ends, after its cleanups. No library needed.

```ts
intent('a retry waits a second')
  .given('fake timers and a flaky fetch', (_, t) => {
    t.clock.install()
    const fetch = t.mock.fn(async () => ({ ok: false }))
    return { fetch }
  })
  .when('the client retries', async ({ fetch }, t) => {
    void retry(fetch)
    await t.clock.tickAsync(1_000)
  })
  .then('it fetched twice', ({ fetch }) => expect(fetch.mock.callCount()).toBe(2))
```

Use `t.mock.fn()` for spies and stubs and `t.mock.method(obj, 'name', impl)` to replace a method. `t.clock.install()` fakes `setTimeout`, `setInterval`, `setImmediate`, their clear functions, and `Date`, starting at the current time. `tickAsync(ms)` runs timers in deadline order and settles promise continuations between callbacks. Intended's own timeouts stay real. See [clock tools](docs/writing-intents.md#mocks-and-time) for the full API. To replace a module the code under test imports, load that code with `mockImport('./checkout.ts', { './db.ts': { save } })`: a fresh copy, linked to the mocks, with no flag and nothing to restore ([module mocks](docs/writing-intents.md#module-mocks)).

### Snapshots

```ts
intent('the receipt')
  .given('an order', () => ({ order: placeOrder() }))
  .then('it matches', ({ order }) => expect(renderReceipt(order)).toMatchSnapshot())
```

- The first run writes `__snapshots__/<file>.snap.md` next to the test. Later runs compare and fail with a diff. `intended -u` accepts the new values.
- Snapshot files are Markdown, so they read and diff well in review. Strings are stored verbatim (text, HTML, CLI output); other values through a deterministic `util.inspect` with sorted keys.
- In CI (`CI` set) a missing snapshot fails instead of being written.
- Snapshots of deleted intents, or ones an intent stopped checking, are reported as obsolete and removed with `-u`. A filtered run never removes snapshots of intents it did not run.
- Parallel workers never write files: the coordinator applies every change at the end, so the result is the same with any isolation or pool.
- `toMatchSnapshot('name')` names a snapshot instead of numbering it.
- `toMatchInlineSnapshot()` keeps the snapshot in the test itself: the first run (or `-u`) writes the value into the call as a template literal, indented under it. The same CI and `-u` rules apply. A call that sees different values in one run (a loop or an `intent.each` table) is reported and not written; use `toMatchSnapshot` there.

## CLI

```
intended [paths...]          run (default)
intended list --json         discover without running
intended rerun --failed      rerun the last run's failures
intended spec                living documentation from titles
intended mcp                 MCP server for agents (needs @intendedjs/mcp)
intended init [--agents] [--e2e]
```

Useful flags: `--grep`, `--tag`, `--id`, `--shard 2/4`, `--isolation file|intent|serial`, `--pool threads|processes`, `--retries`, `--repeat`, `--seed`, `--bail`, `--changed`, `--watch`, `--reporter tree|compact|ndjson|junit[=file]|html[=dir]`, `--inspect`. Run `intended --help` for all of them.

### HTML report

`intended --reporter compact --reporter html` also writes `.intended/report/index.html`: a single self-contained page with status filters, search, failures opened by default, diffs, context, output, screenshots copied next to it and a copy button for each rerun command. It works from `file://`, so CI can upload the folder as an artifact. Light and dark follow the system setting.

### Debugging

`intended --inspect` (or `--inspect-brk`) runs one process worker with Node's inspector on, one intent at a time, with intent and step timeouts switched off so a breakpoint never times out. Attach from Chrome (`chrome://inspect`) or VS Code.

### Coverage

`intended --coverage` prints line, branch and function coverage of your source files and writes `.intended/coverage/lcov.info` for Codecov, Coveralls or your editor. `--coverage-min 80` fails the run when line coverage is below 80%.

- Every JS/TS file under the root is reported, including files no intent loads (at 0%). Test files, config, `*.d.ts`, `node_modules`, `dist`, `build` and `coverage` are left out. Narrow it with `coverage: { include: ['src/**'], exclude: ['src/generated/**'] }` in `intended.config.ts`.
- It uses V8's built-in coverage in every worker (threads or processes) and maps straight to your `.ts` lines, because Node's type stripping keeps every offset. Type-only lines are not counted.
- Branches are V8 blocks plus each function, as c8 counts them. A worker killed for hanging loses its coverage.

## VS Code

The [Intended extension](https://marketplace.visualstudio.com/items?itemName=MikeChau.intended-vscode) ([source](packages/vscode)) puts intents in VS Code's Testing view, down to each `given`, `when` and `then` step. It shows failures inline at the failing line, with a diff. Debugging stops at breakpoints inside steps, with timeouts off. Coverage is drawn in the editor. Continuous run reruns the intents a save affects.

## JetBrains IDEs

The [Intended plugin](https://plugins.jetbrains.com/plugin/37393-intended) ([source](packages/jetbrains)) for WebStorm, IntelliJ IDEA Ultimate and the other JetBrains IDEs adds a run icon next to each intent and feature, a test tree down to each step, Rerun Failed Tests and debugging with timeouts off.

## For AI agents

- `intended list --json` shows what is covered without running anything.
- The `compact` reporter (default when not on a TTY) prints one line on green and, on failure, only the failing step, diff, context, captured output and a rerun command.
- `--reporter ndjson` streams events that validate against [`schema/events.v1.json`](packages/intended/schema/events.v1.json).
- [`@intendedjs/mcp`](packages/mcp) exposes `list_intents`, `run_intents`, `get_failure`, `rerun_failed`, `get_spec` and `get_coverage`. `get_coverage` returns the least covered files with their uncovered functions and the source of the lines that never ran, so an agent can write the missing intents and check the gap closed.
- `intended init --agents` writes an `AGENTS.md` section and a skill file that teach agents the idioms.

## End-to-end testing

[`@intendedjs/playwright`](packages/playwright) gives each intent a fresh browser context, keeps a screenshot and an accessibility snapshot on failure, records traces on retries, and caches logins per worker. [`@intendedjs/http`](packages/http) covers API tests. The [shop example](examples/shop/README.md) walks through a unit suite, an HTTP suite and a parallel browser suite.

## Benchmarks

Medians of 5 runs after a warm-up, on an Apple M1 with 8 cores and Node 22.22. Lower is better.

**Real projects.** `pnpm bench:realworld` converts the test suites of [radashi](https://github.com/radashi-org/radashi) (Vitest), [Pathe](https://github.com/unjs/pathe) (Vitest), and [ts-pattern](https://github.com/gvergnaud/ts-pattern) (Jest) with `intended-codemod`, then times the files that convert without test-body edits (Pathe's gets one recorded edit for repeated titles) under each runner. Project setup and exclusions are recorded in [the migration proof](docs/real-project-migrations.md).

| Runner | radashi, 154 files, 780 tests |
| --- | ---: |
| Intended (default, 7 workers) | 869 ms |
| Intended (2 workers, tuned) | **716 ms** |
| Vitest 5.1, isolation off | 879 ms |
| Vitest 5.1 (default) | 4542 ms |
| Vitest 2.1, the version radashi uses | 10173 ms |

Radashi was remeasured on 2026-12-11 with `pnpm bench:realworld --suite radashi --runs 5 --intended-workers 2 --packed`. The Intended rows use the installed JavaScript tarball in a clean consumer directory; a separate loader audit rejects workspace runtime imports. Project and test TypeScript stay unchanged. The two-worker row tunes Intended only. Other benchmark tables retain their previous measurements. For diagnostic comparison, the workspace-source runtime measured 935 ms with default workers and 749 ms with two workers; the table shows the packed JS users install.

Intended reuses a worker across files ([ADR 0004](docs/adr/0004-workers-keep-registries.md)), as Vitest does with isolation off. Their default-worker medians are close when Intended runs as packed JavaScript (869 versus 879 ms). The two-worker packed row is 18% faster than Intended's packed default in this sample. Vitest's default starts a fresh environment for every file.

| Runner | ts-pattern, 52 of 53 files, 463 tests |
| --- | ---: |
| Intended (default) | **1363 ms** |
| Jest 30, ts-jest transpile-only | 1660 ms |
| Jest 30, ts-pattern's config (ts-jest type-checks each file) | 3896 ms |

Intended strips types without checking them, so transpile-only Jest is the like-for-like row; it takes 1.22 times as long in this run. 52 of the 53 test files run; `wildcards` repeats titles in a loop, which Intended rejects, so it is skipped.

| Runner | Pathe, 1 of 2 files, 343 tests |
| --- | ---: |
| Intended (default) | **210 ms** |
| Vitest 3.0, the version Pathe uses | 519 ms |
| Vitest 5.1 (default) | 349 ms |
| Vitest 5.1, isolation off | 331 ms |

Pathe's second file needs an inline snapshot format update and is excluded under every runner. [Migration proof and manual steps](docs/real-project-migrations.md).

**Synthetic suites.** `pnpm bench` runs the same generated suite under each runner (Vitest 5.1, Jest 30, Mocha 12).

| Runner | 24 files × 20 tests, ~15 ms I/O + CPU each | 24 files × 100 tiny CPU-only tests |
| --- | ---: | ---: |
| Intended, threads, file isolation (default) | 1575 ms | 873 ms |
| Intended, threads, intent isolation | **1466 ms** | 1000 ms |
| Intended, processes | 1735 ms | 1043 ms |
| node:test | 1646 ms | 944 ms |
| Vitest, threads | 1955 ms | 1175 ms |
| Vitest, forks (default) | 2192 ms | 1266 ms |
| Jest (default) | 2320 ms | 2811 ms |
| Mocha, serial (default) | 8122 ms | 3456 ms |
| Mocha `--parallel` | 1614 ms | **817 ms** |

**Browser.** `pnpm bench:browser` runs 12 files × 10 page tests (load a page, click, check the text) under Playwright Test 1.65 and under Intended with `@intendedjs/playwright`.

| Runner | 120 page tests |
| --- | ---: |
| Intended (default) | **6318 ms** |
| Playwright Test, `--workers 7` | 7500 ms |
| Playwright Test (default, half the cores) | 7712 ms |

Read them with care: one machine, cold CLI runs, not watch-mode reruns, where Vitest's module graph shines. Vitest also pays for its Vite transform pipeline, which buys features these suites do not use.

## Packages

| Package | Purpose |
| --- | --- |
| [`intended`](packages/intended) | Core, CLI, reporters, `expect` |
| [`@intendedjs/mcp`](packages/mcp) | MCP server |
| [`@intendedjs/playwright`](packages/playwright) | Browser E2E |
| [`@intendedjs/http`](packages/http) | Typed HTTP client and `api()` step |
| [`@intendedjs/codemod`](packages/codemod) | Convert `describe`/`it` suites |
| [Intended for VS Code](https://marketplace.visualstudio.com/items?itemName=MikeChau.intended-vscode) | Testing view, inline failures, debugging, coverage |
| [Intended for JetBrains IDEs](https://plugins.jetbrains.com/plugin/37393-intended) | Gutter run icons, step-level test tree, debugging |

## Docs

- [Documentation index](docs/index.md): [getting started](docs/getting-started.md), [writing intents](docs/writing-intents.md), [assertions](docs/assertions.md), [configuration](docs/configuration.md), [CLI](docs/cli.md), [agents and editors](docs/agents.md)
- [Shop example](examples/shop/README.md)
- [Architecture](docs/ARCHITECTURE.md) and [decision log](docs/adr)
- [Product requirements](prd.md) and [roadmap](docs/ROADMAP.md)

## Contributing

Bug reports, ideas and pull requests are welcome. Start with the [contributing guide](CONTRIBUTING.md). Everyone taking part agrees to the [code of conduct](CODE_OF_CONDUCT.md). Report security issues privately, as described in [SECURITY.md](SECURITY.md).

## License

[MIT](LICENSE)
