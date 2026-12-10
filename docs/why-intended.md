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
- **The `expect` you know.** The Jest and Vitest matchers, asymmetric matchers, `resolves`/`rejects`, spy matchers (on Node mocks and Jest-style mocks) and inline snapshots. See [Assertions](assertions.md).
- **No build step, no dependencies.** Node 22.18+ runs `.intent.ts` files directly. Intended has no runtime dependencies; mocks and fake timers are Node's own.
- **Reuse without hooks.** A step like `twoTees` is a value: share it across files, give it parameters, or group several into one with `steps()`. See [Writing intents](writing-intents.md).
- **Built for agents and editors.** A versioned NDJSON event stream, stable ids, exact rerun commands, `list --json` and an MCP server. The VS Code extension shows every intent and step. See [Agents and editors](agents.md).
- **Browser tests in the same runner.** [`@intendedjs/playwright`](../packages/playwright/README.md) gives each intent a fresh browser context and attaches a screenshot and an accessibility snapshot to every failure.

## Speed

Medians of 5 runs after a warm-up, on an Apple M1 with 8 cores and Node 22.22. Every number comes from a script in the repository, so you can run it on your own machine.

**A real project.** [radashi](https://github.com/radashi-org/radashi)'s own test suite, converted with the codemod. Timed on the 139 of 158 files (658 tests) that convert with no manual change, so every runner runs the same tests (`pnpm bench:realworld`).

| Runner | Time |
| --- | ---: |
| Intended (default) | **840 ms** |
| Vitest 5.1, isolation off | 924 ms |
| Vitest 5.1 (default) | 4624 ms |
| Vitest 2.1, the version radashi uses | 10811 ms |

**Browser.** 120 page tests (load a page, click, check the text) against Playwright Test 1.65 (`pnpm bench:browser`).

| Runner | Time |
| --- | ---: |
| Intended with `@intendedjs/playwright` | **6318 ms** |
| Playwright Test, 7 workers | 7500 ms |
| Playwright Test (default) | 7712 ms |

**Synthetic suites.** The [README](../README.md#benchmarks) has the full table for Intended, `node:test`, Vitest, Jest and Mocha (`pnpm bench`). Intended is fastest when each test waits on a little I/O, and close behind Mocha `--parallel` on 2,400 tiny CPU-only tests. Jest takes 1.5 and 3.2 times as long as Intended.

What the numbers mean:

- Intended reuses a worker across files ([why](adr/0004-workers-keep-registries.md)), as Vitest does with isolation off. That row is the like-for-like comparison: Intended is about 10% faster. Vitest's default starts a fresh environment for each file, which takes 5.5 times as long on this suite.
- These are cold runs of the whole suite. In watch mode, Vitest's module graph reruns only what changed and is very fast.
- One machine, one project. Run the scripts on yours.

## Switching

```sh
npx @intendedjs/codemod 'src/**/*.test.ts'
```

The [codemod](../packages/codemod/README.md) rewrites Jest, Vitest, Mocha and `node:test` files into plain Intended code: `describe` becomes `feature`, `beforeEach` becomes a reusable step, `vi.fn`/`jest.fn` and `spyOn` become `t.mock`, fake timers become Node's timers, and `done` callbacks become promises. For TypeScript projects it writes an `intended.config.ts` that keeps extensionless imports working. Anything it cannot convert exactly is commented out and listed as a TODO with its line, so nothing changes silently.

On radashi it converted all 158 files. 139 needed no manual change at all. The other 19 had 37 TODOs between them, most of them fake-timer calls such as `advanceTimersByTimeAsync`, which have no exact Node equivalent. Outside the tests, the project needed `transformTypes: true` for one class with a parameter property, and a stand-in for its Vite alias to its own package name, which a bundler-free runner does not read.

## When not to switch

Intended is a good fit for Node code: libraries, services, APIs and browser flows through Playwright. Stay where you are, or move only part of a suite, if:

- **Your tests render components with JSX or need a DOM.** Intended runs Node's type stripping, not a bundler, so JSX does not run and there is no jsdom or happy-dom environment. Test the real page with `@intendedjs/playwright` instead.
- **You rely on module mocking.** `vi.mock` and `jest.mock` are hoisted above imports. Node's module mocks need `--experimental-test-module-mocks` and are not hoisted, so the codemod leaves them as TODOs. Dependency injection converts cleanly.
- **Your tests lean on async timer draining.** `advanceTimersByTimeAsync`, `runAllTimersAsync` and friends have no Node equivalent. Tick and await explicitly.
- **Your imports depend on a bundler.** Vite plugins, aliases and tsconfig `paths` are not read. Extensionless imports work with `resolveExtensions`, and `enum` with `transformTypes` (see [Configuration](configuration.md)).
- **You cannot use Node 22.18 or later.** Intended needs its built-in TypeScript support.
- **You need a stable 1.0 API today.** Intended is pre-release, and the API may still change.
