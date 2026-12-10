# Assertions and snapshots

`expect` is the core assertion library. It follows the Jest and Vitest names. Browser tests can use Playwright's `expect` from `@intendedjs/playwright` instead. The two are different objects. The shop example imports Playwright's as `expect` and the core one as `check` when it needs both.

```ts
import { expect } from 'intended'

expect(1 + 2).toBe(3)
await expect(Promise.resolve(1)).resolves.toBe(1)
await expect(Promise.reject(new Error('no'))).rejects.toThrow('no')
```

A failed assertion throws `AssertionError` with `expected`, `actual` and, when the values differ in structure, a line diff. Reporters print that diff. `+` lines are what the code produced. `-` lines are what the assertion asked for.

## Matchers

Call these on `expect(actual)`, on `.not`, on `.resolves`, and on `.rejects`.

| Matcher | Passes when |
| --- | --- |
| `toBe(value)` | `Object.is`. |
| `toEqual(value)` | Deep equality. Prototypes, `undefined` properties and array holes are ignored. |
| `toStrictEqual(value)` | Deep equality, plus prototypes, `undefined` properties and holes. |
| `toMatchObject(subset)` | `actual` has at least the keys in `subset`, compared with `toEqual` rules. The diff shows only those keys. |
| `toContain(item)` | A string includes `String(item)`, or an iterable contains an item by `Object.is` or `toEqual`. |
| `toContainEqual(item)` | A non-string iterable contains an item deeply equal to `item`. |
| `toHaveLength(n)` | `actual.length === n`. |
| `toHaveProperty(path, value?)` | The path exists. A dotted string or a string array. With `value`, that location equals it. |
| `toMatch(pattern)` | A string includes `pattern`, or matches it when `pattern` is a `RegExp`. |
| `toBeTypeOf(type)` | `typeof actual === type`. `null` has type `'object'`. |
| `toBeInstanceOf(ctor)` | `instanceof`. |
| `toBeTruthy` / `toBeFalsy` | The same as `!!value` and `!value`. |
| `toBeNull` / `toBeUndefined` / `toBeDefined` / `toBeNaN` | Those checks. |
| `toBeCloseTo(n, digits = 2)` | Within `10^-digits / 2`. |
| `toBeGreaterThan` / `toBeGreaterThanOrEqual` / `toBeLessThan` / `toBeLessThanOrEqual` | Number or bigint comparison. |
| `toThrow(expected?)` / `toThrowError(expected?)` | `actual` is a function and it throws. See below. |
| `toHaveBeenCalled()` | The spy has at least one call. |
| `toHaveBeenCalledTimes(n)` / `toHaveBeenCalledOnce()` | The spy has exactly `n` calls, or exactly one call. |
| `toHaveBeenCalledWith(...args)` | At least one call's arguments deeply equal `args`. |
| `toHaveBeenLastCalledWith(...args)` | The last call's arguments deeply equal `args`. |
| `toHaveBeenNthCalledWith(n, ...args)` | Call `n`'s arguments deeply equal `args` (1-based). |
| `toHaveReturned()` / `toHaveReturnedTimes(n)` | At least one call returned without throwing, or exactly `n` calls did. |
| `toHaveReturnedWith(value)` | At least one call returned a deeply equal value. |
| `toHaveLastReturnedWith(value)` | The last call returned a deeply equal value without throwing. |
| `toHaveNthReturnedWith(n, value)` | Call `n` returned a deeply equal value without throwing (1-based, including throwing calls). |
| `toBeCalled`, `toBeCalledTimes`, `toBeCalledWith`, `lastCalledWith`, `nthCalledWith`, `toReturn`, `toReturnTimes`, `toReturnWith`, `lastReturnedWith`, `nthReturnedWith` | Jest's older names for the spy matchers above, so converted suites run unchanged. |
| `toThrowErrorMatchingSnapshot()` | A function throws and its error message matches the stored snapshot. |
| `toThrowErrorMatchingInlineSnapshot(snapshot?)` | A function throws and its error message matches the inline literal. First runs and `-u` write it into the call. |
| `toMatchSnapshot(name?)` | Matches the stored snapshot. |
| `toMatchInlineSnapshot(expected?)` | Matches the literal written into the call. |

`toThrowError` is an alias of `toThrow`, including on `.rejects`.

Spy matchers accept Node `mock.fn()`, `t.mock.fn()` and `mock.method()` spies, and Jest/Vitest-shaped spies. Argument and return comparisons use `toEqual` rules, including asymmetric matchers. Counts must be non-negative integers; call numbers must be positive integers. Non-spies fail with an explanatory message.

`toThrow()` with no argument accepts any throw. A string means the message includes it. A regular expression is tested against the message. A function is used as a constructor (`instanceof`). An object is a subset match of the thrown value.

`.resolves` waits for a promise, or for a function that returns one, and asserts on the value. `.rejects` asserts on the rejection. On `.rejects`, the `toThrow` matchers see the reason as if the function had thrown it. Other matchers see the reason as the actual value.

A step body can `await` these. The intent timeout still applies.

## Asymmetric matchers

These stand in for a value inside `toEqual`, `toStrictEqual`, `toMatchObject`, `toContain`, `toContainEqual` and the spy argument/return matchers. A matcher that succeeds is replaced by the actual value in the diff, so the diff marks only the real differences.

```ts
expect(user).toEqual({
  id: expect.any(Number),
  name: expect.any(String),
  tags: expect.arrayContaining(['admin']),
})
```

| Call | Matches |
| --- | --- |
| `expect.anything()` | Any value except `null` and `undefined`. |
| `expect.any(Number)` and the other boxed primitives | A primitive or a boxed value of that type. `expect.any(Date)` is `instanceof Date`. |
| `expect.objectContaining(subset)` | An object with at least those properties. |
| `expect.arrayContaining(items)` | An array that contains each item, in any order. |
| `expect.stringContaining(text)` | A string that includes `text`. |
| `expect.stringMatching(pattern)` | A string that matches a string source or a `RegExp`. |
| `expect.closeTo(n, digits?)` | A number within the same window as `toBeCloseTo`. |
| `expect.not.objectContaining` and the other `not.*` forms | The inverse of that matcher. |

`expect.any` requires a constructor. The return type is `any`, so a matcher fits inside a typed expected value:

```ts
const want: User = { id: expect.any(Number), name: 'ada' }
expect(user).toEqual(want)
```

### Counting assertions

`expect.assertions(n)` fails the intent unless exactly `n` matchers run in it, and `expect.hasAssertions()` unless at least one does. They catch assertions that never ran, such as ones in a callback that was not called. Matchers in every step of the intent count, and intents running concurrently count separately.

```ts
intent('calls back with the loaded cart', async () => {
  expect.assertions(1)
  await loadCart('c1', (cart) => expect(cart.items).toEqual([]))
})
```

## Snapshots

```ts
intent('the receipt')
  .given('an order', () => ({ order: placeOrder() }))
  .then('it matches', ({ order }) => expect(renderReceipt(order)).toMatchSnapshot())
```

The first local run writes `test/__snapshots__/receipt.intent.ts.snap.md` beside the intent file. Later runs compare. `intended -u` accepts the new value. In CI (the `CI` variable set) a missing snapshot fails instead of being written.

The file is Markdown. Strings are stored as text. Other values go through a deterministic `util.inspect` with sorted keys.

`toMatchSnapshot('name')` uses that name. Without a name, snapshots in one intent are numbered in call order.

A snapshot whose intent was deleted, or that an intent stopped checking, is reported as obsolete. `-u` removes it. A filtered run does not remove snapshots belonging to intents it did not run.

Workers only compare. The coordinator writes the files after the run, so the result does not depend on worker count or isolation.

### Inline snapshots

```ts
expect(render(user)).toMatchInlineSnapshot()
```

The first run, or `-u`, writes the value into the call as a template literal, indented to the call site. The same CI rule applies: a missing inline snapshot fails when `CI` is set.

A call that sees two different values in one run is reported and left unchanged. That happens with a loop, or with `intent.each`, when each row reaches the same call. Use `toMatchSnapshot` there.

Only the final attempt is written. A retry that failed first does not leave its value in the file.

## What a failure contains

On a failing or flaky intent the reporters include:

- the status of each step
- `expected`, `actual` and the diff, when the matcher set them
- the location of the assertion, with framework frames removed
- the context, after `redact` and with a size limit
- artifacts from `t.attach`
- the tail of captured stdout and stderr
- a `rerun` command

`toEqual` on a large object is easier to read than `toBe` on a serialized string. Prefer `toMatchObject` when only a few fields matter.
