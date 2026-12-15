# Why Intended

If you write tests with Vitest, Jest or Mocha today, Intended keeps what you know (`expect`, its matchers, spies, fake timers) and changes how a test is put together. State flows from step to step instead of through shared `let` variables, every failure names the step that broke, and the suite runs as fast as your current runner or faster. One command converts an existing suite.

## The same test, both ways

A Vitest suite with a `beforeEach` and a spy:

```ts
import { describe, beforeEach, test, expect, vi } from 'vitest'
import { Cart } from '../src/cart.ts'

describe('checkout', () => {
  let cart: Cart
  beforeEach(() => {
    cart = new Cart()
    cart.add({ sku: 'tee', price: 20 }, 2)
  })

  test('a 10% code lowers the total', () => {
    cart.apply('SAVE10')
    expect(cart.total).toBe(36)
  })

  test('payment is charged once', async () => {
    const charge = vi.fn(async () => ({ ok: true }))
    await cart.checkout({ charge })
    expect(charge).toHaveBeenCalledOnce()
  })
})
```

The same tests in Intended:

```ts
import { feature, intent, step, expect } from 'intended'
import { Cart } from '../src/cart.ts'

const twoTees = step('a cart with two $20 tees', () => {
  const cart = new Cart()
  cart.add({ sku: 'tee', price: 20 }, 2)
  return { cart }
})

feature('checkout', () => {
  intent('a 10% code lowers the total')
    .given(twoTees)
    .when('SAVE10 is applied', ({ cart }) => cart.apply('SAVE10'))
    .then('the total is $36', ({ cart }) =>
      expect(cart.total).toBe(36))

  intent('payment is charged once')
    .given(twoTees)
    .and('a payment gateway', (_, t) => ({
      charge: t.mock.fn(async () => ({ ok: true })),
    }))
    .when('the shopper checks out', ({ cart, charge }) =>
      cart.checkout({ charge }))
    .then('the card is charged once', ({ charge }) =>
      expect(charge).toHaveBeenCalledOnce())
})
```

There is no `let cart` for every test to share. `twoTees` returns the cart, and the later steps receive it, typed, with no annotations. The spy comes from `t.mock`, Node's own mock tracker, and is restored when the intent ends. When the total is wrong, the output says which step broke and what the context held:

```
✗ a 10% code lowers the total  test/checkout.intent.ts:11:3
  ✓ given a cart with two $20 tees
  ✓ when SAVE10 is applied
  ✗ then the total is $36
      expected 36 to be 40
      at test/checkout.intent.ts:14:64
  context: { cart: Cart { items: [{ sku: "tee", price: 20, qty: 2 }], discount: 0.1 } }
  rerun: intended run --id 'test/checkout.intent.ts::checkout > a 10% code lowers the total'
```

## What you gain

- **Tests that read as behavior.** Each step has a title, so a test is a short specification, and a failure points at the step, not only at a line.
- **No shared mutable state.** Steps return what they create, so intents do not share closures. That is what lets them run in parallel safely, across threads or processes, without `beforeEach` resets.
- **Every outcome in one run.** `then` steps are soft: all of them run, so one run shows every broken outcome instead of stopping at the first.
- **The `expect` you know.** The Jest and Vitest matchers, asymmetric matchers, `resolves`/`rejects`, `expect.assertions`, spy matchers (on Node mocks and Jest-style mocks) and inline snapshots. See [Assertions](assertions.md).
- **No build step, no required dependencies.** Node 22.18+ runs `.intent.ts` files directly. Node-only suites need no runtime dependencies; JSX uses an optional TypeScript peer. Mocks are Node's own, and `t.clock` adds async fake timers on top of Node's.
- **Reuse without hooks.** A step like `twoTees` is a value: share it across files, give it parameters, or group several into one with `steps()`. See [Writing intents](writing-intents.md).
- **Built for agents and editors.** A versioned NDJSON event stream, stable ids, exact rerun commands, `list --json` and an MCP server. The VS Code extension shows every intent and step. See [Agents and editors](agents.md).
- **Browser tests in the same runner.** [`@intendedjs/playwright`](../packages/playwright/README.md) gives each intent a fresh browser context and attaches a screenshot and an accessibility snapshot to every failure.

## Speed

Medians of 5 runs after a warm-up, on an Apple M1 with 8 cores and Node 22.22. Every number comes from a script in the repository, so you can run it on your own machine.

**Real projects.** The test suites of [radashi](https://github.com/radashi-org/radashi) (Vitest), [Pathe](https://github.com/unjs/pathe) (Vitest), and [ts-pattern](https://github.com/gvergnaud/ts-pattern) (Jest), converted with the codemod. Each is timed on the files that convert without test-body edits (Pathe's gets one recorded edit for repeated titles), with matching passing-test counts checked for every runner (`pnpm bench:realworld`).

| Runner | radashi, 154 files, 780 tests |
| --- | ---: |
| Intended (default, 7 workers) | 869 ms |
| Intended (2 workers, tuned) | **716 ms** |
| Vitest 5.1, isolation off | 879 ms |
| Vitest 5.1 (default) | 4542 ms |
| Vitest 2.1, the version radashi uses | 10173 ms |

Radashi remeasured on 2026-12-11 with `pnpm bench:realworld --suite radashi --runs 5 --intended-workers 2 --packed`: one warm-up and five timed runs per runner, with 780 passing tests verified in every run. The two-worker row tunes Intended only; the Vitest rows retain their existing worker settings. The other benchmark tables retain their previous measurements.

The Intended rows use a real pnpm tarball installed outside the workspace, including the CLI, worker code and the `intended` imports in tests and configuration. A separate untimed loader audit rejects workspace runtime imports and verifies those entry points load JavaScript. Radashi's library and tests remain TypeScript in every comparison. For diagnostic comparison, the workspace-source runtime measured 935 ms with default workers and 749 ms with two workers. The table shows the packed JS users install; packing reduced the default-worker median by 7% in this sample.

This suite has short test bodies and a shared TypeScript import graph. Profiling showed startup and repeated import/type processing across workers dominate, so more workers can make it slower. Two workers reduced the packed runtime's time by 18% here. Set `workers: 2` in a project's Intended config, or pass `--workers 2`, to try that configuration. The default remains unchanged for workloads that benefit from more parallelism.

The runtime also now builds negated and promise matcher sets on demand and skips type-import analysis when no eligible import exists. These remove unnecessary allocations and processing, but paired Radashi runs did not establish a consistent whole-suite default speedup from those changes alone.

| Runner | ts-pattern, 52 of 53 files, 463 tests |
| --- | ---: |
| Intended (default) | **1363 ms** |
| Jest 30, ts-jest transpile-only | 1660 ms |
| Jest 30, ts-pattern's config (type-checks each file) | 3896 ms |

| Runner | Pathe, 1 of 2 files, 343 tests |
| --- | ---: |
| Intended (default) | **210 ms** |
| Vitest 3.0, the version Pathe uses | 519 ms |
| Vitest 5.1 (default) | 349 ms |
| Vitest 5.1, isolation off | 331 ms |

Pathe's second file needs an inline snapshot format update and is excluded under every runner. [Migration proof and manual steps](real-project-migrations.md).

**Browser.** 120 page tests (load a page, click, check the text) against Playwright Test 1.65 (`pnpm bench:browser`).

| Runner | Time |
| --- | ---: |
| Intended with `@intendedjs/playwright` | **6318 ms** |
| Playwright Test, 7 workers | 7500 ms |
| Playwright Test (default) | 7712 ms |

**Synthetic suites.** The [README](../README.md#benchmarks) has the full table for Intended, `node:test`, Vitest, Jest and Mocha (`pnpm bench`). Intended is fastest when each test waits on a little I/O, and close behind Mocha `--parallel` on 2,400 tiny CPU-only tests. Jest takes 1.5 and 3.2 times as long as Intended.

What the numbers mean:

- Intended reuses a worker across files ([why](adr/0004-workers-keep-registries.md)), as Vitest does with isolation off. The default-worker rows are the like-for-like comparison: Intended and Vitest with isolation off are close (869 versus 879 ms). The explicitly tuned packed-JS two-worker row is 19% faster than Vitest with isolation off on its existing worker settings. Vitest's default starts a fresh environment for each file, which takes about 5 times as long on radashi.
- Intended strips types without checking them, so on ts-pattern transpile-only Jest is the like-for-like row: it takes 1.22 times as long in this run. Type-checking in the test run, ts-pattern's own setup, takes 2.86 times as long. 52 of the 53 test files run; `wildcards` repeats titles in a loop, which Intended rejects.
- These are cold runs of the whole suite. In watch mode, Vitest's module graph reruns only what changed and is very fast.
- One machine, three projects. Run the scripts on yours.

## Switching

```sh
npx @intendedjs/codemod 'src/**/*.test.ts'
```

The [codemod](../packages/codemod/README.md) rewrites Jest, Vitest, Mocha and `node:test` files into plain Intended code: `describe` becomes `feature`, `beforeEach` becomes a reusable step, `vi.fn`/`jest.fn` and `spyOn` become `t.mock`, fake timers (the async ones too) become `t.clock`, `vi.mock` and `jest.mock` with or without a factory become [`mockImport`](writing-intents.md#module-mocks), and `done` callbacks become promises. For TypeScript projects it writes an `intended.config.ts` that keeps extensionless imports working. Anything it cannot convert exactly is commented out and listed as a TODO with its line, so nothing changes silently.

The current benchmark runs 154 of Radashi's 158 files (780 tests), 52 of ts-pattern's 53 test files (463 tests), and one of Pathe's two files (343 tests). Radashi still needs a stand-in for its dynamic Vite alias. ts-pattern's `wildcards` and one Pathe table repeat titles, which Intended rejects; the benchmark skips `wildcards` and numbers Pathe's rows by hand. The [real-project proof](real-project-migrations.md) also runs selected Cosmiconfig and Autosteer suites with module mocks, listing every manual step and checking original and converted test counts.

## Examples and properties

Intended tests are examples: each intent pins down one thing you meant to happen, such as a pro user's cart showing a $4.80 discount. Property-based tools work the other way round. They generate inputs or user actions and check rules that must always hold, such as "saving and loading returns the same cart" or "no page ever returns a 500", which finds the cases nobody thought to write down. Bombadil applies that idea to browser UIs.

The two answer different questions, so use both. Write intents for the behavior you intend, and add properties where the input space is too big to list. [fast-check runs inside any step](writing-intents.md#property-based-checks), seeded by `--seed` so a failure replays exactly.

## When not to switch

Intended is a good fit for Node code: libraries, services, APIs and browser flows through Playwright. Stay where you are, or move only part of a suite, if:

- **Your tests need bundler plugins, CSS imports or Vue/Svelte single-file compilation.** [JSX and DOM component tests](configuration.md#jsx-and-dom-component-tests) run directly with TypeScript and jsdom or happy-dom. Bundler-specific transforms still need precompiled components or testing the real page with `@intendedjs/playwright`.
- **Your imports depend on a bundler plugin.** Vite plugins do not run. Aliases work with `alias` (the codemod copies tsconfig paths and supported static Vite/Jest mappings), extensionless imports with `resolveExtensions`, and `enum` with `transformTypes` (see [Configuration](configuration.md)).
- **You cannot use Node 22.18 or later.** Intended needs its built-in TypeScript support.
- **Your CommonJS mocks need dynamic `import()`, explicit `createRequire`, or `require` of local ES modules.** [`mockImport`](writing-intents.md#module-mocks) isolates ordinary CommonJS `require` graphs, but those mixed-loader paths do not inherit its mocks.
- **You need a stable 1.0 API today.** Intended is pre-release, and the API may still change.
