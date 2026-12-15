# Writing intents

An intent is a title plus an ordered list of steps. The runner calls each step with the context so far and a tools object. A step that returns a plain object adds those fields to the context. Any other return value is kept for that step only.

```ts
import { intent, expect } from 'intended'

intent('a discount lowers the total')
  .given('a cart', () => ({ cart: { total: 50, codes: [] as string[] } }))
  .and('a code', () => ({ code: 'SAVE10' }))
  .when('the code is applied', ({ cart, code }) => {
    cart.total = 45
    cart.codes.push(code)
  })
  .then('the total is $45', ({ cart }) => expect(cart.total).toBe(45))
  .and('the code is listed', ({ cart }) => expect(cart.codes).toContain('SAVE10'))
```

## Context

Return an object literal when the next step should see a new field:

```ts
.given('a user', async () => ({ user: await createUser() }))
```

Class instances do not merge. `() => new Account(10)` does not put `account` on the context. Return `{ account: new Account(10) }`.

Later keys replace earlier ones. `and` and `but` continue the current phase, so a second `given` can add fields the first one did not have.

A value with `Symbol.dispose` or `Symbol.asyncDispose` is disposed after the cleanups that same step registered. The cleanups can still use the resource.

TypeScript follows the same rule. Object literals show up on the next step. An `interface` return type merges at runtime and stays off the context type, because TypeScript cannot tell an interface from a class. The types are the smaller set. The reason is [ADR 0002](adr/0002-plain-object-merge-rule.md).

## Order

The order is `given`, then `when`, then `then`. The types reject a `given` after a `when`, and the loader rejects it too, so a `.js` file gets the same error.

| Phase | On failure |
| --- | --- |
| `given`, `when` | Later steps are `blocked`. |
| `then` | Later `then` steps still run. |
| `when.catching` | The thrown value is stored as `error` and the step passes. If the function returns, the step fails. |

```ts
intent('overdrawing is refused')
  .given('an account with $10', () => ({ account: new Account(10) }))
  .when.catching('the user withdraws $30', ({ account }) => account.withdraw(30))
  .then('it threw', ({ error }) => expect(error).toBeInstanceOf(Error))
  .and('the balance is unchanged', ({ account }) => expect(account.balance).toBe(10))
```

A step may be `async` or return a promise. A step that never settles hits the intent timeout. The timeout aborts `t.signal`.

## One step

A pure check does not need the chain:

```ts
intent('adds', () => expect(1 + 2).toBe(3))
```

That form is one `then`. It is not chainable.

## Features

```ts
feature('Checkout', () => {
  intent('a discount code lowers the total', { tags: ['pricing'], timeout: 2_000 })
    .given(/* ... */)
})
```

`tags` are strings you select with `--tag` and skip with `--exclude-tag`. `timeout` overrides the config for this intent, in milliseconds. `retries` overrides the configured extra-attempt budget; `0` disables retries for this intent.

The id is the file, the feature names, and the title, joined so a person can read it:

```
test/checkout.intent.ts::Checkout > a discount code lowers the total
```

Titles are unique inside a file and feature. A duplicate is a load error, unlike in Jest and Vitest, because reruns, the editor and reports find an intent by its id. In a loop, make each title unique, for example with the index:

```ts
values.forEach((value, i) => {
  intent(`matches ${typeof value} values (#${i})`, () => { /* ... */ })
})
```

`feature` may be `async`. The loader waits for the body. Intents declared after an `await` belong to that feature. A body that throws, or never settles, is a load error.

```ts
feature('users', async () => {
  const rows = await loadUsers()
  intent.each(rows)('$name can sign in', ({ name }) => expect(name).toBeTruthy())
})
```

Nested features join the id with ` > `.

## Tables

`intent.each(rows)` declares one intent per row. A plain-object row is the starting context. An array or a primitive becomes `{ value }`.

```ts
intent.each([
  { a: 1, b: 2, sum: 3 },
  { a: 2, b: 2, sum: 4 },
])('adds $a and $b', ({ a, b, sum }) => expect(a + b).toBe(sum))
```

Titles and step titles replace `$key`, `$a.b` and `$index`. `$$` is a literal `$`. A `$key` that is not on the row is a load error. `$5` stays as text, because a leading digit is a price, not a key.

The same modifiers as `intent` apply in front of `.each`:

```ts
intent.only.each(rows)('focus $name', ({ name }) => expect(name).toBeTruthy())
intent.skip.each(rows)('later $name', ({ name }) => expect(name).toBeTruthy())
intent.concurrent.each(rows)('parallel $name', async ({ name }) => {
  await work(name)
})
```

Chain steps when one row needs setup:

```ts
intent.each([{ amount: 30, left: 70 }])('withdraw $amount')
  .given('an account with $100', () => ({ account: new Account(100) }))
  .when('the user withdraws', ({ account, amount }) => account.withdraw(amount))
  .then('the balance remains', ({ account, left }) => expect(account.balance).toBe(left))
```

Each row gets its own id, with a short hash of the row so two identical rows stay distinct. An empty array is a load error.

## Property-based checks

A table lists the cases you thought of. A property states a rule that holds for every input, and a generator searches for the input that breaks it. [fast-check](https://fast-check.dev/) works inside any step, with no adapter:

```sh
npm i -D fast-check
```

```ts
import fc from 'fast-check'
import { intent, expect } from 'intended'
import { load, save } from '../src/cart.ts'

const carts = fc.array(fc.record({ sku: fc.string(), qty: fc.nat() }))

intent('any cart survives a save and load', (_, t) =>
  fc.assert(
    fc.property(carts, (cart) => expect(load(save(cart))).toEqual(cart)),
    { seed: Math.floor(t.random() * 2 ** 31) },
  ))
```

Seeding fast-check from `t.random()` ties it to `--seed`: the same seed and intent id generate the same inputs, and the printed rerun command and `intended rerun --failed` keep the seed, so a failure found in CI replays exactly. Without `--seed`, `t.random()` uses seed 0, so every run checks the same inputs. To explore new ones, give CI a fresh seed each run, such as `--seed $RANDOM` (it also shuffles the order).

When the rule breaks, fast-check shrinks the input to the smallest one that still fails, and the failure names it. Here `load` drops lines with a quantity of 0 (`intended --seed 7`):

```
✗ any cart survives a save and load  test/cart.intent.ts:7:1
  ✗ then any cart survives a save and load
      Property failed after 40 tests
      { seed: 370913584, path: "39:1:1:1:1:1", endOnFailure: true }
      Counterexample: [[{"sku":"","qty":0}]]
      Shrunk 5 time(s)
```

fast-check tries 100 inputs by default. A bug that needs a rare input can slip past one run; raise `numRuns` in the options when a property guards something important.

## Reuse

A step is a value. Its argument type is the context it requires.

```ts
import { step, steps, type IntentStart } from 'intended'

const anAccount = (n: number) =>
  step(`an account with $${n}`, () => ({ account: new Account(n) }))

intent('withdrawing cash')
  .given(anAccount(100))
  .when('the user withdraws $30', ({ account }) => account.withdraw(30))
  .then('the balance is $70', ({ account }) => expect(account.balance).toBe(70))
```

`steps()` groups several steps of one kind. Each step reports on its own. Setup groups go in `.given()`, actions in `.when()`, checks in `.then()`. A group that mixes kinds is a load error.

```ts
const funded = steps('a funded account', (it) =>
  it.given(anAccount(100)).and('a note', () => ({ note: 'payroll' })),
)

const stillSolvent = steps('still solvent', (it: IntentStart<{ account: Account }>) =>
  it.then('the balance is positive', ({ account }) => expect(account.balance).toBeGreaterThan(0)),
)

intent('payroll lands')
  .given(funded)
  .when('interest is applied', ({ account }) => {
    account.balance += 1
  })
  .then(stillSolvent)
```

A function in another file may declare whole intents. Call it from each intent file that should run them. Each file gets its own copy and its own id. The step locations stay in the shared file, so an editor opens the source that was written.

## Tools

The second argument is the same for every step:

```ts
.given('a tenant', (_, t) => {
  t.cleanup(() => dropTenant(t.namespace))
  return { email: `${t.namespace}@example.test` }
})
```

| Field | Use |
| --- | --- |
| `t.id`, `t.title`, `t.attempt` | The intent id, its title, and the 1-based attempt (`--retries`, `--repeat`). |
| `t.signal` | Aborted when the intent is skipped or times out. Pass it to `fetch` and other cancelable work. |
| `t.worker` | `{ index, port }`. `port` is `basePort + index * 10` (default base 40000). |
| `t.namespace` | Unique per attempt. Put it in emails, schema names and tenant ids so parallel intents do not collide. |
| `t.random()` | A float in `[0, 1)`. The same `--seed` and intent id produce the same sequence; without `--seed`, the seed is 0. |
| `t.skip()` | Stop this intent as skipped, abort its signal and block remaining steps. Cleanups still run. |
| `t.retries()` / `t.retries(n)` | Read or change this intent's retry budget. Changes persist across its retry attempts. |
| `t.metric(name, value)` | Record a named finite number. Names are non-empty strings; the last value for each name wins. |
| `t.cleanup(fn)` | Runs after the intent, last registered first, including on failure. `fn` receives `{ status }`. |
| `t.afterStep(check)` | Runs registered checks in order after each later step that ran, including failed and timed-out steps, excluding skipped and blocked steps, with fresh checks on each attempt. |
| `t.attach(name, path, contentType?)` | Adds a file to the intent result. Reporters and `get_failure` can show it. |
| `t.mock` | Node's `node:test` mock tracker, private to this intent. Restored after cleanups. |
| `t.clock` | Fake timers with async advancement and automatic restoration after cleanups. |
| `t.waitFor(fn, options?)` / `t.waitUntil(fn, options?)` | Poll `fn` until it stops throwing / returns a truthy value, as in Vitest. Options: a timeout in ms or `{ timeout, interval, message }` (1000 and 50 by default). Real time even under `t.clock`; stops when the intent aborts. |
| `t.stubGlobal(key, value)` / `t.stubEnv(key, value)` | Replace a global or set (with `undefined`, delete) an environment variable. Restored after cleanups; `t.unstubAllGlobals()` and `t.unstubAllEnvs()` restore them earlier. |

Checks are awaited within the step's deadline; the first throw fails a passed step through its normal error path and stops later checks, while throws after failed or timed-out steps are ignored.

```ts
.given('a page check', ({ pageErrors }, t) => {
  t.afterStep(() => {
    expect(pageErrors.splice(0)).toEqual([])
  })
})
```

`artifactPath(t, file)` from `intended` returns a path under `.intended/artifacts/<id>/attempt-N/`. Create the file, then `t.attach` it.

```ts
import { artifactPath } from 'intended'

.when('a trace is written', (_, t) => {
  const path = artifactPath(t, 'notes.txt')
  writeFileSync(path, 'hello')
  t.attach('notes', path, 'text/plain')
})
```

### Metrics

```ts
intent('responds quickly', async (_, t) => {
  const start = performance.now()
  await request()
  t.metric('latencyMs', performance.now() - start)
})
```

Metrics describe the intent without changing its outcome. A name must be a string containing non-whitespace text, and a value must be a finite number. Recording the same name again replaces its value. Calls are allowed during steps, including per-intent setup, and rejected during cleanup or after execution. Each attempt starts with no measurements; with retries or `--repeat`, final results carry only the final attempt's metrics, never an accumulation. Unmeasured results omit the `metrics` field. NDJSON, HTML, JUnit and MCP expose measurements; tree and compact output stay unchanged.

### Shared resource limits

```ts
intent('charges a card', { uses: ['stripe'] }, async (_, t) => {
  await chargeCard(t.namespace)
})
```

Set `limits: { stripe: 1 }` in config to cap this resource across every worker and concurrent intent. Every used name must exist in config; unknown names are discovery errors. An attempt acquires all its resources together before setup, and holds them through cleanup. Each retry or repetition acquires separately. Waiting does not consume the intent timeout. See [named concurrency limits](configuration.md#named-concurrency-limits).

### Runtime skip and retries

Call `t.skip()` when a prerequisite is unavailable at runtime. It throws a control signal and aborts `t.signal`; do not catch it as an application error. The current step is skipped and later steps are blocked. Registered cleanups receive the skipped status. An earlier failure or a failing cleanup still makes the intent fail. Skip and retry controls are only available during steps, including per-intent setup, not during cleanup.

Use `{ retries: n }` to override config/CLI retries for one intent, or `t.retries(n)` to change the budget while it runs. Counts must be nonnegative safe integers and represent additional attempts. `t.retries()` returns the current budget. A runtime change persists into the next attempt; reducing it below attempts already used stops further retries. A retry that ends by skipping is reported as skipped. `--repeat` controls the number of repetitions independently, and debugging disables retries.

## Mocks and time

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

`t.mock.fn()` builds a spy. `t.mock.method(obj, 'name', impl)` replaces a method.

#### Module mocks

`mockImport` imports the code under test with some of the modules it uses replaced:

```ts
import { intent, expect, mockImport } from 'intended'
import { mock } from 'node:test'

const save = mock.fn(() => 'saved')
const { checkout } = await mockImport('./checkout.ts', {
  './db.ts': { save },
  'node:fs': { readFileSync: () => '{}' },
  './prices.ts': (real) => ({ ...real, rate: 2 }),
})

intent('checkout saves the cart', () => {
  checkout()
  expect(save.mock.callCount()).toBe(1)
})
```

- Each call loads a fresh copy of the entry file and every project file it imports, linked to the mocks. Packages in `node_modules` and built-ins stay shared unless they are mocked. Nothing leaks to other files or intents, and nothing needs restoring.
- Keys and entries resolve from the calling file, like `import`, with the TypeScript fallbacks of `resolveExtensions`. A key is a project file, a package name or a built-in.
- A value is the module's exports. A function receives the real module and returns them, for partial mocks. Without a `default` key, the default import is the whole mock.
- Call it at the top of a file, as a hoisted `vi.mock` would be, or inside an intent for mocks that differ per intent. An array of entries loads them in one copy, so they share their dependencies: `const [cart, store] = await mockImport(['./cart.ts', './store.ts'], mocks)`.
- The fresh copy runs the code's module-level side effects again. A value from it is not the same object as one from a normal import of the same file. Mocking a package reaches your files that import it, not other packages that do.
- Both ESM and CommonJS entries work. CommonJS `.cjs`, `.cts` and `.js` files in a CommonJS package get a separate `require` cache per generation, including transitive project dependencies, cycles and JSON. The result's `default` is `module.exports`; its named exports are the object's enumerable properties. Filenames, `require.resolve`, `require.cache`, directives, stacks and coverage retain their native meaning. Background: [ADR 0006](adr/0006-module-mocks-by-generation.md) and [ADR 0008](adr/0008-commonjs-module-mocks.md).
- A CommonJS `require` of a default-only mock receives that default value, allowing callable replacements: `{ dependency: { default: () => 'mocked' } }`. With named exports it receives the exports object, including named overrides from a partial factory.
- CommonJS `import()` and explicit `createRequire` calls use Node's ordinary loader and do not inherit these mocks. Requiring a local ES module from a mocked CommonJS graph is an explicit error; mock that dependency explicitly or use an ESM version of the code under test.

#### Changing mocks between intents

When only a function's behavior changes, keep one imported graph and one stable Node spy. Reset its calls and implementation in a reusable step, and restore them with `t.cleanup` even when an assertion fails. Tag every intent using this shared graph `serial`: changing one shared spy is unsafe in concurrent intents.

Given `db.ts` exporting `load = () => 'real'` and `checkout.ts` calling `load()` inside `checkout()`:

<!-- changing-mocks:shared:start -->
```ts
import { intent, expect, mockImport, step } from 'intended'
import { mock } from 'node:test'
import { load as realLoad } from './db.ts'

const load = mock.fn(realLoad)
const app = await mockImport<typeof import('./checkout.ts')>('./checkout.ts', {
  './db.ts': { load },
})

const sharedCheckout = step('the shared checkout with a clean spy', (_, t) => {
  load.mock.restore()
  load.mock.resetCalls()
  t.cleanup(() => {
    load.mock.restore()
    load.mock.resetCalls()
  })
  return { checkout: app.checkout, load }
})

intent('a shared checkout uses a different result', { tags: ['serial'] })
  .given(sharedCheckout)
  .when('the database returns a mock value', ({ load }) => {
    load.mock.mockImplementation(() => 'mocked')
  })
  .then('checkout sees it without another import', ({ checkout, load }) => {
    expect(checkout()).toBe('mocked')
    expect(load).toHaveBeenCalledTimes(1)
  })

intent('a shared checkout returns to the real implementation', { tags: ['serial'] })
  .given(sharedCheckout)
  .then('checkout uses the original function', ({ checkout, load }) => {
    expect(checkout()).toBe('real')
    expect(load).toHaveBeenCalledTimes(1)
  })
```
<!-- changing-mocks:shared:end -->

The graph loads once per worker. Its module state remains shared. Updating a spy changes later calls through that function reference, including references captured by CommonJS `require`; it cannot change a value computed during module initialization or replace an already imported primitive export. Do not run unawaited work that uses the shared spy after an intent finishes.

For concurrent intents, fresh module state, or different dependency exports, put `mockImport` in a reusable given step. Test bodies then select a fixture instead of repeating import calls:

<!-- changing-mocks:fresh:start -->
```ts
import { intent, expect, mockImport, step } from 'intended'

const aCheckout = (value?: string) => step('a fresh checkout', async (_, t) => {
  const load = t.mock.fn(() => value)
  const app = await mockImport<typeof import('./checkout.ts')>('./checkout.ts',
    value === undefined ? {} : { './db.ts': { load } })
  return { app, load }
})

intent.concurrent('an isolated checkout uses a mock')
  .given(aCheckout('mocked'))
  .then('its spy belongs to this intent', ({ app, load }) => {
    expect(app.checkout()).toBe('mocked')
    expect(load).toHaveBeenCalledTimes(1)
  })

intent.concurrent('an isolated checkout uses the real dependency')
  .given(aCheckout())
  .then('no database mock is installed in this generation', ({ app, load }) => {
    expect(app.checkout()).toBe('real')
    expect(load).not.toHaveBeenCalled()
  })
```
<!-- changing-mocks:fresh:end -->

Each use of `aCheckout` creates a fresh generation and per-intent spies, so it can run concurrently. Retries run setup again. Omitting the dependency from the mock table uses its real implementation in the new generation; older generations keep their mocks. Existing static imports are unchanged. Packages, built-ins and the CommonJS mixed-loader limitations above still apply.

| Migrating from | Intended pattern |
| --- | --- |
| `vi.doMock` / `jest.doMock` for a different function result | Change the stable spy in the serialized pattern, or pass that intent's dependencies to a reusable given step. |
| `vi.resetModules` / `jest.resetModules` for module-local state | Use the fresh fixture. A new generation is necessary to rerun module initialization; resetting call history alone cannot reset module state. |
| `vi.unmock` / `jest.unmock` to use a real dependency | Omit its key in the fresh fixture's mock table. To return a shared function spy to its original behavior, use its Node context's `restore()`. |

These are migration patterns rather than global mock-registry APIs. In particular, Vitest's `unmock` is hoisted, while `doMock` affects later imports; preserve the original setup order when migrating. See [Vitest's module API](https://vitest.dev/api/vi#vi-domock). The codemod leaves these calls as TODOs with guidance to the patterns instead of silently changing their timing.

#### Automatic module mocks

`automock(realModule)` makes a fresh graph of Node spies. Use it when every exported function should initially return `undefined`:

```ts
import { automock, intent, expect, mockImport } from 'intended'

const db = automock(await import('./db.ts'))
const { checkout } = await mockImport('./checkout.ts', { './db.ts': db })

intent('saves the checkout', () => {
  db.save.mock.mockImplementation(() => 'saved')
  checkout()
  expect(db.save).toHaveBeenCalled()
})
```

If you do not need a reference to the spies, pass the helper as the factory: `await mockImport('./checkout.ts', { './db.ts': automock })`. This works with ESM and CommonJS dependencies. Automatic CommonJS mocks retain callable `module.exports` even when they also expose named members.

- Functions, constructors, methods and accessors become `node:test` `mock.fn()` spies without calling the original code. Generated functions keep their name and take zero parameters. Their Node contexts support `mockImplementation`, `resetCalls` and call assertions.
- Primitive values stay unchanged. Objects and custom prototypes are cloned recursively; arrays become empty. Cycles, symbol properties and repeated references are preserved, so named and default exports referring to the same function share one spy.
- Each helper call creates new spies. Spies created at file scope are shared by that file's intents, so reset their calls explicitly when needed. `Automocked<T>` preserves function and constructor argument types and exposes typed Node mock contexts.
- Importing the real module still executes its top-level initialization. The helper does not search `__mocks__` directories, load manual mocks, or enable Jest/Vitest global automocking settings.

The codemod converts literal, top-level `vi.mock(path)` and `jest.mock(path)` calls into this helper and wires the code under test through `mockImport`, just as it does for explicit factories. Unsupported module mocks in the same file still produce TODOs instead of a partial conversion.

`t.clock` wraps the intent's Node MockTimers. `install({ now, apis, advanceWithRealTime })` defaults to the real current time and `['setTimeout', 'setInterval', 'setImmediate', 'Date']`. It also replaces the corresponding `node:timers` and `node:timers/promises` exports, including named ESM imports. `advanceWithRealTime: true` advances every 20 real milliseconds; a positive number selects the interval. Intended's intent, step and cleanup timeouts keep using real timers.

| Method | Behavior |
| --- | --- |
| `tick(ms)` | Fire due timers in deadline order, each seeing its own deadline as the current time, including timers scheduled within the window. Ends at start + ms. |
| `tickAsync(ms)` | Fire due timers one by one in deadline order, breaking ties by creation order. Yield a real macrotask before and between callbacks so promise chains settle. Includes nested timers within the window. Ends at start + ms. |
| `next()` / `nextAsync()` | Fire the earliest deadline, including ties. No-op with no pending timers. |
| `runAll()` / `runAllAsync()` | Drain timers, including recursively scheduled timers. Throw after 10,000 callbacks to catch infinite intervals. |
| `runOnlyPending()` / `runOnlyPendingAsync()` | Advance to the last deadline pending at the call, firing everything due by then, as Vitest's `runOnlyPendingTimers` does. |
| `setTime(numberOrDate)` | Change wall time without firing timers or changing their remaining delays. Node requires nonnegative finite milliseconds. |
| `now()` / `pending()` | Current fake wall time in milliseconds / pending timer count. An interval counts once. |
| `uninstall()` | Restore globals and module exports, stop real advancement and cancel queued async advances. Safe to call again. Automatic after intent cleanups. |

Async advances run in call order, so an unawaited `nextAsync()` still starts and can resolve a promise your test is awaiting. During deadline-based advancement, zero-delay timers created by callbacks wait one fake millisecond, as in Vitest. Await an async advance when you need its result or errors. Timer callback return values are not awaited.

`tick` and `tickAsync` fire the same timers in the same order; the async version also lets promises settle between callbacks. The clock covers Node's four timer APIs, without faking `performance`, `hrtime`, `nextTick` or `queueMicrotask`. As with Node MockTimers, global clocks should be used in serial intents, and timer functions captured before installation remain real. Use `t.clock` to advance an installed clock rather than mixing it with direct `t.mock.timers` calls.

An interval with an omitted or non-finite delay first fires immediately, then repeats every millisecond. This keeps wall time finite, unlike the omitted-delay interval behavior observed in Vitest 5.1.2. An explicit zero interval is subject to the 10,000-callback loop limit.

For code you own, you can instead pass `createClock()` from `intended` into the subject. That injectable clock does not patch globals, and its `clock.tick(ms)` fires due timers in order.

## Selection inside the file

| Form | Effect |
| --- | --- |
| `intent.only` | Run only these intents. In CI this is an error unless `--allow-only` is set. |
| `intent.skip` | Report as skipped. |
| `intent.todo(title)` | A title with no body. Reported as todo, not as a failure. |
| `intent.concurrent` | May run beside other concurrent intents in the same worker, up to `maxConcurrency` (default 5). |
| `{ tags: ['serial'] }` | Runs after every other selected intent, one at a time. |

`intent.concurrent` is for intents that are safe to overlap inside one worker. Intents in different files already run in parallel across workers. See [configuration](configuration.md) for isolation.

## Shared data

Intents in one file do not share `let` bindings in a useful way: two workers can load the file, and two intents in one worker can be concurrent. Put per-intent data on the context, and name it with `t.namespace`. Put process-wide services in an [environment](configuration.md#environments).

Top-level `await` is allowed. The loader waits until the module settles, then reads the registry.
