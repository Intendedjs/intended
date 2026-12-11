import { inspect } from 'node:util'
import { diffLines } from './diff.ts'
import { pretty, short } from './format.ts'
import { isUserFrame, parseFrames } from './stack.ts'

export class AssertionError extends Error {
  override name = 'AssertionError'
  readonly expected?: string
  readonly actual?: string
  readonly diff?: string
  constructor(message: string, details: { expected?: unknown; actual?: unknown; showDiff?: boolean } = {}) {
    super(message)
    if ('expected' in details) this.expected = short(details.expected)
    if ('actual' in details) this.actual = short(details.actual)
    if (details.showDiff)
      this.diff =
        typeof details.expected === 'string' && typeof details.actual === 'string'
          ? diffLines(details.expected, details.actual)
          : diffLines(pretty(details.expected), pretty(details.actual))
  }
}

export interface Matchers<R = void> {
  toBe(expected: unknown): R
  toEqual(expected: unknown): R
  toStrictEqual(expected: unknown): R
  toMatchObject(expected: object): R
  toContain(item: unknown): R
  /** Passes if any item of an array, Set or other iterable deeply equals `item` (toEqual rules). */
  toContainEqual(item: unknown): R
  toHaveLength(length: number): R
  toHaveProperty(path: string | string[], value?: unknown): R
  toMatch(pattern: RegExp | string): R
  toBeTypeOf(type: string): R
  toBeInstanceOf(ctor: abstract new (...args: never[]) => unknown): R
  toBeTruthy(): R
  toBeFalsy(): R
  toBeNull(): R
  toBeUndefined(): R
  toBeDefined(): R
  toBeNaN(): R
  toBeCloseTo(expected: number, digits?: number): R
  toBeGreaterThan(n: number | bigint): R
  toBeGreaterThanOrEqual(n: number | bigint): R
  toBeLessThan(n: number | bigint): R
  toBeLessThanOrEqual(n: number | bigint): R
  /**
   * Compares with the stored snapshot in `__snapshots__/<file>.snap.md`. The first run writes it;
   * `intended -u` updates it; CI fails when it is missing. Strings are stored verbatim.
   */
  toMatchSnapshot(name?: string): R
  /**
   * Compares with the snapshot written in the call itself. The first run (or `intended -u`) writes the value into the
   * test file: `expect(cart).toMatchInlineSnapshot(\`{ total: 3 }\`)`. CI fails when it is empty.
   */
  toMatchInlineSnapshot(snapshot?: string): R
  /** Passes if the function throws. `expected` matches message text, a RegExp, an error class or a subset object. */
  toThrow(expected?: string | RegExp | (abstract new (...args: never[]) => unknown) | object): R
  toThrowError(expected?: string | RegExp | (abstract new (...args: never[]) => unknown) | object): R
  toThrowErrorMatchingSnapshot(): R
  toThrowErrorMatchingInlineSnapshot(snapshot?: string): R
  toHaveBeenCalled(): R
  toHaveBeenCalledTimes(n: number): R
  toHaveBeenCalledWith(...args: unknown[]): R
  toHaveBeenLastCalledWith(...args: unknown[]): R
  toHaveBeenNthCalledWith(n: number, ...args: unknown[]): R
  toHaveBeenCalledOnce(): R
  toHaveReturned(): R
  toHaveReturnedTimes(n: number): R
  toHaveReturnedWith(value: unknown): R
  toHaveLastReturnedWith(value: unknown): R
  toHaveNthReturnedWith(n: number, value: unknown): R
  /** Jest's older names for the spy matchers above, kept so converted suites run unchanged. */
  toBeCalled(): R
  toBeCalledTimes(n: number): R
  toBeCalledWith(...args: unknown[]): R
  lastCalledWith(...args: unknown[]): R
  nthCalledWith(n: number, ...args: unknown[]): R
  toReturn(): R
  toReturnTimes(n: number): R
  toReturnWith(value: unknown): R
  lastReturnedWith(value: unknown): R
  nthReturnedWith(n: number, value: unknown): R
}

export interface Expectation extends Matchers {
  not: Matchers
  resolves: Matchers<Promise<void>> & { not: Matchers<Promise<void>> }
  rejects: Matchers<Promise<void>> & { not: Matchers<Promise<void>> }
}

type Check = { pass: boolean; message: (not: boolean) => string; expected?: unknown; actual?: unknown; diff?: boolean }
type MatcherImpl = (actual: unknown, ...args: never[]) => Check

const neg = (not: boolean) => (not ? 'not ' : '')
const multiline = (a: unknown, b: unknown) => typeof a === 'string' && typeof b === 'string' && (a.includes('\n') || b.includes('\n'))

/** Installed by the worker; absent when `expect` runs outside Intended. */
const SNAPSHOT_HOOK = Symbol.for('intended.snapshot')
type SnapshotHook = (value: unknown, name?: string) => { pass: boolean; message: string; expected?: string; actual?: string }
const INLINE_HOOK = Symbol.for('intended.inlineSnapshot')
type InlineHook = (value: unknown, stored: string | undefined, at: { file: string; line: number; column: number }) => ReturnType<SnapshotHook>

const matchers: Record<keyof Matchers, MatcherImpl> = {
  toMatchSnapshot: (actual, name?: string) => {
    const hook = (globalThis as { [SNAPSHOT_HOOK]?: SnapshotHook })[SNAPSHOT_HOOK]
    if (!hook) throw new Error('toMatchSnapshot only works inside an intent run by Intended')
    const r = hook(actual, name)
    return {
      pass: r.pass,
      message: (not) => (not ? 'toMatchSnapshot cannot be negated' : r.message),
      ...(r.expected !== undefined ? { expected: r.expected, actual: r.actual, diff: true } : {}),
    }
  },
  toMatchInlineSnapshot: (actual, snapshot?: string) => {
    const hook = (globalThis as { [INLINE_HOOK]?: InlineHook })[INLINE_HOOK]
    if (!hook) throw new Error('toMatchInlineSnapshot only works inside an intent run by Intended')
    if (snapshot !== undefined && typeof snapshot !== 'string') throw new TypeError('toMatchInlineSnapshot takes the snapshot as a string literal')
    // The call site is where the snapshot gets written.
    const at = parseFrames(new Error().stack).find(isUserFrame)
    if (!at) throw new Error('toMatchInlineSnapshot could not find its call site')
    const r = hook(actual, snapshot, at)
    return {
      pass: r.pass,
      message: (not) => (not ? 'toMatchInlineSnapshot cannot be negated' : r.message),
      ...(r.expected !== undefined ? { expected: r.expected, actual: r.actual, diff: true } : {}),
    }
  },
  toBe: (actual, expected: unknown) => ({
    pass: Object.is(actual, expected),
    message: (not) =>
      !not && equals(actual, expected)
        ? `expected ${short(actual)} to be ${short(expected)} (same value); they are deeply equal but not the same reference, use toEqual`
        : `expected ${short(actual)} ${neg(not)}to be ${short(expected)}`,
    expected,
    actual,
    diff: (typeof actual === 'object' && typeof expected === 'object') || multiline(actual, expected),
  }),
  toEqual: (actual, expected: unknown) => ({
    pass: equals(actual, expected),
    message: (not) => `expected value ${neg(not)}to equal ${short(expected)}`,
    expected: shown(expected, actual),
    actual,
    diff: true,
  }),
  toStrictEqual: (actual, expected: unknown) => ({
    pass: equals(actual, expected, true),
    message: (not) => `expected value ${neg(not)}to strictly equal ${short(expected)}`,
    expected: shown(expected, actual),
    actual,
    diff: true,
  }),
  toMatchObject: (actual, expected: object) => ({
    pass: typeof actual === 'object' && actual !== null && matchesSubset(actual, expected),
    message: (not) => `expected object ${neg(not)}to match ${short(expected)}`,
    expected: shown(expected, actual),
    actual: typeof actual === 'object' && actual !== null ? pick(actual, expected) : actual,
    diff: true,
  }),
  toContain: (actual, item: unknown) => ({
    pass:
      typeof actual === 'string'
        ? actual.includes(String(item))
        : actual != null && typeof (actual as Iterable<unknown>)[Symbol.iterator] === 'function'
          ? [...(actual as Iterable<unknown>)].some((x) => Object.is(x, item) || equals(x, item))
          : false,
    message: (not) => `expected ${short(actual)} ${neg(not)}to contain ${short(item)}`,
    expected: item,
    actual,
  }),
  toContainEqual: (actual, item: unknown) => ({
    pass: actual != null && typeof actual !== 'string' && typeof (actual as Iterable<unknown>)[Symbol.iterator] === 'function' && [...(actual as Iterable<unknown>)].some((x) => equals(x, item)),
    message: (not) => `expected ${short(actual)} ${neg(not)}to contain an item equal to ${short(item)}`,
    expected: item,
    actual,
  }),
  toHaveLength: (actual, length: number) => {
    const got = (actual as { length?: unknown } | null)?.length
    return { pass: got === length, message: (not) => `expected length ${neg(not)}to be ${length}, received ${short(got)}`, expected: length, actual: got }
  },
  toHaveProperty: (actual, path: string | string[], ...rest: unknown[]) => {
    const keys = Array.isArray(path) ? path : path.split('.')
    let cur: unknown = actual
    let found = true
    for (const key of keys) {
      if (cur == null || !(key in Object(cur))) {
        found = false
        break
      }
      cur = (cur as Record<string, unknown>)[key]
    }
    const checkValue = rest.length > 0
    return {
      pass: found && (!checkValue || equals(cur, rest[0])),
      message: (not) => `expected ${short(actual)} ${neg(not)}to have property ${keys.join('.')}${checkValue ? ` = ${short(rest[0])}` : ''}`,
      ...(checkValue && found ? { expected: rest[0], actual: cur, diff: true } : {}),
    }
  },
  toMatch: (actual, pattern: RegExp | string) => ({
    pass: typeof actual === 'string' && (typeof pattern === 'string' ? actual.includes(pattern) : pattern.test(actual)),
    message: (not) => `expected ${short(actual)} ${neg(not)}to match ${short(pattern)}`,
    expected: pattern,
    actual,
  }),
  toBeTypeOf: (actual, type: string) => ({
    pass: typeof actual === type,
    message: (not) => `expected ${short(actual)} ${neg(not)}to be of type ${short(type)}, received ${typeof actual}`,
    expected: type,
    actual: typeof actual,
  }),
  toBeInstanceOf: (actual, ctor: abstract new (...args: never[]) => unknown) => ({
    pass: actual instanceof ctor,
    message: (not) => `expected ${short(actual)} ${neg(not)}to be an instance of ${ctor.name}`,
  }),
  toBeTruthy: (actual) => ({ pass: !!actual, message: (not) => `expected ${short(actual)} ${neg(not)}to be truthy` }),
  toBeFalsy: (actual) => ({ pass: !actual, message: (not) => `expected ${short(actual)} ${neg(not)}to be falsy` }),
  toBeNull: (actual) => ({ pass: actual === null, message: (not) => `expected ${short(actual)} ${neg(not)}to be null` }),
  toBeUndefined: (actual) => ({ pass: actual === undefined, message: (not) => `expected ${short(actual)} ${neg(not)}to be undefined` }),
  toBeDefined: (actual) => ({ pass: actual !== undefined, message: (not) => `expected value ${neg(not)}to be defined` }),
  toBeNaN: (actual) => ({ pass: Number.isNaN(actual), message: (not) => `expected ${short(actual)} ${neg(not)}to be NaN` }),
  toBeCloseTo: (actual, expected: number, digits = 2) => ({
    pass: typeof actual === 'number' && Math.abs(expected - actual) < 10 ** -digits / 2,
    message: (not) => `expected ${short(actual)} ${neg(not)}to be close to ${expected} (${digits} digits)`,
    expected,
    actual,
  }),
  toBeGreaterThan: (actual, n: number | bigint) => compare(actual, n, '>', (a, b) => a > b),
  toBeGreaterThanOrEqual: (actual, n: number | bigint) => compare(actual, n, '>=', (a, b) => a >= b),
  toBeLessThan: (actual, n: number | bigint) => compare(actual, n, '<', (a, b) => a < b),
  toBeLessThanOrEqual: (actual, n: number | bigint) => compare(actual, n, '<=', (a, b) => a <= b),
  toThrow: throwCheck,
  toThrowError: throwCheck,
  toThrowErrorMatchingSnapshot: (actual) => matchers.toMatchSnapshot(thrownMessage(actual)),
  toThrowErrorMatchingInlineSnapshot: (actual, snapshot?: string) => matchers.toMatchInlineSnapshot(thrownMessage(actual), snapshot as never),
  toHaveBeenCalled: (actual) => countCheck(spy(actual).calls.length, 0, 'called', true),
  toHaveBeenCalledTimes: (actual, n: number) => countCheck(spy(actual).calls.length, n, 'called'),
  toHaveBeenCalledOnce: (actual) => countCheck(spy(actual).calls.length, 1, 'called'),
  toHaveBeenCalledWith: (actual, ...args: unknown[]) => {
    const { calls } = spy(actual)
    return valueCheck(calls.some((call) => equals(call, args)), calls, args, 'called with')
  },
  toHaveBeenLastCalledWith: (actual, ...args: unknown[]) => {
    const call = spy(actual).calls.at(-1)
    return valueCheck(call !== undefined && equals(call, args), call, args, 'last called with')
  },
  toHaveBeenNthCalledWith: (actual, n: number, ...args: unknown[]) => {
    const { calls } = spy(actual)
    positiveIndex(n)
    const call = calls[n - 1]
    return valueCheck(call !== undefined && equals(call, args), call, args, `called with on call ${n}`)
  },
  toHaveReturned: (actual) => countCheck(spy(actual).results.filter((r) => r.type === 'return').length, 0, 'returned', true),
  toHaveReturnedTimes: (actual, n: number) => countCheck(spy(actual).results.filter((r) => r.type === 'return').length, n, 'returned'),
  toHaveReturnedWith: (actual, value: unknown) => {
    const { results } = spy(actual)
    return valueCheck(results.some((r) => r.type === 'return' && equals(r.value, value)), results, value, 'returned with')
  },
  toHaveLastReturnedWith: (actual, value: unknown) => {
    const result = spy(actual).results.at(-1)
    return valueCheck(result?.type === 'return' && equals(result.value, value), result, value, 'last returned with')
  },
  toHaveNthReturnedWith: (actual, n: number, value: unknown) => {
    const { results } = spy(actual)
    positiveIndex(n)
    const result = results[n - 1]
    return valueCheck(result?.type === 'return' && equals(result.value, value), result, value, `returned with on call ${n}`)
  },
  toBeCalled: (actual, ...args: unknown[]) => matchers.toHaveBeenCalled(actual, ...(args as never[])),
  toBeCalledTimes: (actual, ...args: unknown[]) => matchers.toHaveBeenCalledTimes(actual, ...(args as never[])),
  toBeCalledWith: (actual, ...args: unknown[]) => matchers.toHaveBeenCalledWith(actual, ...(args as never[])),
  lastCalledWith: (actual, ...args: unknown[]) => matchers.toHaveBeenLastCalledWith(actual, ...(args as never[])),
  nthCalledWith: (actual, ...args: unknown[]) => matchers.toHaveBeenNthCalledWith(actual, ...(args as never[])),
  toReturn: (actual, ...args: unknown[]) => matchers.toHaveReturned(actual, ...(args as never[])),
  toReturnTimes: (actual, ...args: unknown[]) => matchers.toHaveReturnedTimes(actual, ...(args as never[])),
  toReturnWith: (actual, ...args: unknown[]) => matchers.toHaveReturnedWith(actual, ...(args as never[])),
  lastReturnedWith: (actual, ...args: unknown[]) => matchers.toHaveLastReturnedWith(actual, ...(args as never[])),
  nthReturnedWith: (actual, ...args: unknown[]) => matchers.toHaveNthReturnedWith(actual, ...(args as never[])),
}

type Spy = { calls: unknown[][]; results: { type: string; value: unknown }[] }

function spy(actual: unknown): Spy {
  const mock = (actual as { mock?: { calls?: unknown; results?: unknown; callCount?: unknown } } | null)?.mock
  if (mock && Array.isArray(mock.calls)) {
    if (typeof mock.callCount === 'function' && mock.calls.every((c) => c && Array.isArray(c.arguments))) {
      return {
        calls: mock.calls.map((c) => c.arguments),
        results: mock.calls.map((c) => ({ type: c.error === undefined ? 'return' : 'throw', value: c.error === undefined ? c.result : c.error })),
      }
    }
    if (mock.calls.every(Array.isArray) && Array.isArray(mock.results) && mock.results.every((r) => r && typeof r.type === 'string')) {
      return { calls: mock.calls, results: mock.results }
    }
  }
  throw new AssertionError(`expected a spy with mock.calls and mock results, received ${short(actual)}`)
}

function positiveIndex(n: number) {
  if (!Number.isInteger(n) || n < 1) throw new TypeError('expected a positive integer call number (1-based)')
}

function countCheck(actual: number, expected: number, action: string, any = false): Check {
  if (!Number.isInteger(expected) || expected < 0) throw new TypeError('expected a non-negative integer count')
  return {
    pass: any ? actual > 0 : actual === expected,
    message: (not) => `expected spy ${neg(not)}to have ${action} ${any ? 'at least once' : `${expected} times`}, received ${actual}`,
    expected: any ? '> 0' : expected,
    actual,
  }
}

function valueCheck(pass: boolean, actual: unknown, expected: unknown, action: string): Check {
  return {
    pass,
    message: (not) => `expected spy ${neg(not)}to have ${action} ${short(expected)}, received ${short(actual)}`,
    expected: shown(expected, actual),
    actual,
    diff: true,
  }
}

function thrownMessage(actual: unknown): string {
  if (typeof actual !== 'function') throw new AssertionError(`expected a function, received ${short(actual)}`)
  try {
    actual()
  } catch (error) {
    return error instanceof Error ? error.message : String(error)
  }
  throw new AssertionError('expected function to throw, but it returned')
}

function throwCheck(actual: unknown, ...rest: unknown[]): Check {
  if (typeof actual !== 'function') return { pass: false, message: () => `expected a function, received ${short(actual)}` }
  try {
    actual()
  } catch (error) {
    return thrownMatches(error, rest)
  }
  return { pass: false, message: (not) => (not ? 'expected function not to throw' : 'expected function to throw, but it returned') }
}

function thrownMatches(error: unknown, rest: unknown[]): Check {
  if (rest.length === 0) return { pass: true, message: () => `expected function not to throw, but it threw ${short(error)}` }
  const want = rest[0]
  const message = error instanceof Error ? error.message : String(error)
  const pass =
    typeof want === 'string'
      ? message.includes(want)
      : want instanceof RegExp
        ? want.test(message)
        : typeof want === 'function'
          ? error instanceof (want as new () => unknown)
          : typeof error === 'object' && error !== null && matchesSubset(error, want as object)
  return {
    pass,
    message: (not) => `expected thrown error ${neg(not)}to match ${short(want)}, received ${short(error)}`,
    expected: want,
    actual: error,
  }
}

function compare(actual: unknown, n: number | bigint, op: string, fn: (a: number | bigint, b: number | bigint) => boolean): Check {
  const ok = (typeof actual === 'number' || typeof actual === 'bigint') && fn(actual, n)
  return { pass: ok, message: (not) => `expected ${short(actual)} ${neg(not)}to be ${op} ${short(n)}`, expected: n, actual }
}

function run(check: Check, not: boolean, ssf: Function): void {
  if (check.pass !== not) return
  const error = new AssertionError(check.message(not), {
    ...('expected' in check ? { expected: check.expected } : {}),
    ...('actual' in check ? { actual: check.actual } : {}),
    showDiff: !not && check.diff === true,
  })
  Error.captureStackTrace(error, ssf)
  throw error
}

type Apply<R> = (name: string, check: (value: unknown) => void) => R

/** The running intent's assertion count for expect.assertions, kept by execute.ts; undefined outside an intent. */
export type Assertions = { count: number; expected?: number; any?: boolean }
const assertions = () => (globalThis as Record<symbol, (() => Assertions | undefined) | undefined>)[Symbol.for('intended.assertions')]?.()
const counting = (api: string) => {
  const state = assertions()
  if (!state) throw new Error(`${api} must be called while an intent is running`)
  return state
}

const matcherEntries = Object.entries(matchers)

function build<R>(not: boolean, apply: Apply<R>): Matchers<R> {
  const out: Record<string, (...args: never[]) => R> = {}
  for (const [name, impl] of matcherEntries) {
    out[name] = function matcher(...args: never[]) {
      const state = assertions()
      if (state) state.count++
      return apply(name, (value) => run(impl(value, ...args), not, matcher))
    }
  }
  return out as unknown as Matchers<R>
}

function expectValue(actual: unknown): Expectation {
  const settle = async () => {
    try {
      return { ok: true, value: await (typeof actual === 'function' ? (actual as () => unknown)() : actual) }
    } catch (error) {
      return { ok: false, value: error }
    }
  }
  const resolves: Apply<Promise<void>> = async (_name, check) => {
    const { ok, value } = await settle()
    if (!ok) throw new AssertionError(`expected promise to resolve, but it rejected with ${short(value)}`)
    check(value)
  }
  const rejects: Apply<Promise<void>> = async (name, check) => {
    const { ok, value } = await settle()
    if (ok) throw new AssertionError(`expected promise to reject, but it resolved with ${short(value)}`)
    // toThrow inspects the rejection reason as if it were thrown; other matchers see the reason itself.
    check(
      name.startsWith('toThrow')
        ? () => {
            throw value
          }
        : value,
    )
  }
  const sync: Apply<void> = (_name, check) => check(actual)
  let not: Matchers | undefined
  let resolved: Expectation['resolves'] | undefined
  let rejected: Expectation['rejects'] | undefined
  let resolvesNot: Matchers<Promise<void>> | undefined
  let rejectsNot: Matchers<Promise<void>> | undefined
  return {
    ...build(false, sync),
    get not() { return not ??= build(true, sync) },
    get resolves() {
      return resolved ??= { ...build(false, resolves), get not() { return resolvesNot ??= build(true, resolves) } }
    },
    get rejects() {
      return rejected ??= { ...build(false, rejects), get not() { return rejectsNot ??= build(true, rejects) } }
    },
  }
}

/**
 * Recursive equality. Like Jest's toEqual it ignores prototypes and `undefined` properties; `strict` (toStrictEqual)
 * compares both. Asymmetric matchers (`expect.any(Number)`) match on either side.
 */
function equals(a: unknown, b: unknown, strict = false, seen = new Map<object, object>()): boolean {
  if (b instanceof Asymmetric) return b.matches(a)
  if (a instanceof Asymmetric) return a.matches(b)
  if (Object.is(a, b)) return true
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false
  if (seen.get(a) === b) return true
  seen.set(a, b)
  if (strict && Object.getPrototypeOf(a) !== Object.getPrototypeOf(b)) return false
  if (a instanceof Date || b instanceof Date) return a instanceof Date && b instanceof Date && a.getTime() === b.getTime()
  if (a instanceof RegExp || b instanceof RegExp) return String(a) === String(b)
  if (Array.isArray(a) !== Array.isArray(b)) return false
  if (a instanceof Map || b instanceof Map) {
    if (!(a instanceof Map && b instanceof Map) || a.size !== b.size) return false
    for (const [k, v] of a) if (!b.has(k) || !equals(v, b.get(k), strict, seen)) return false
    return true
  }
  if (a instanceof Set || b instanceof Set) {
    if (!(a instanceof Set && b instanceof Set) || a.size !== b.size) return false
    for (const v of a) if (!b.has(v) && ![...b].some((w) => equals(v, w, strict, seen))) return false
    return true
  }
  if (Array.isArray(a)) {
    const bb = b as unknown[]
    // Strict: a hole is not an `undefined` item.
    return a.length === bb.length && a.every((x, i) => (!strict || i in a === i in bb) && equals(x, bb[i], strict, seen)) && (!strict || [...a.keys()].every((i) => i in a === i in bb))
  }
  const keys = (o: object) => Object.keys(o).filter((k) => strict || (o as Record<string, unknown>)[k] !== undefined)
  const ka = keys(a)
  const kb = keys(b)
  return ka.length === kb.length && ka.every((k) => (!strict || Object.hasOwn(b, k)) && equals((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k], strict, seen))
}

function matchesSubset(actual: object, expected: object): boolean {
  if (Array.isArray(expected))
    return Array.isArray(actual) && actual.length === expected.length && expected.every((e, i) => sub(actual[i], e))
  return Object.entries(expected).every(([k, e]) => k in actual && sub((actual as Record<string, unknown>)[k], e))
}
const sub = (a: unknown, e: unknown): boolean =>
  e instanceof Asymmetric
    ? e.matches(a)
    : typeof e === 'object' && e !== null && !(e instanceof Date) && !(e instanceof RegExp)
    ? typeof a === 'object' && a !== null && matchesSubset(a, e)
    : equals(a, e)

/** Projects `actual` onto the keys of `expected`, so a toMatchObject diff only shows relevant keys. */
function pick(actual: object, expected: object): unknown {
  if (Array.isArray(expected) || Array.isArray(actual)) return actual
  const out: Record<string, unknown> = {}
  for (const [k, e] of Object.entries(expected)) {
    const a = (actual as Record<string, unknown>)[k]
    out[k] = typeof e === 'object' && e !== null && typeof a === 'object' && a !== null ? pick(a, e) : a
  }
  return out
}

/** A value that matches by rule instead of by equality: `expect.any(Number)`, `expect.objectContaining({...})`. */
class Asymmetric {
  private readonly text: string
  private readonly rule: (actual: unknown) => boolean
  private readonly inverse: boolean
  constructor(text: string, rule: (actual: unknown) => boolean, inverse = false) {
    this.text = text
    this.rule = rule
    this.inverse = inverse
  }
  matches(actual: unknown): boolean {
    return this.rule(actual) !== this.inverse
  }
  /** How it reads in messages and diffs: `Any<Number>`, `ObjectContaining { id: 1 }`. */
  [inspect.custom](): string {
    return `${this.inverse ? 'Not' : ''}${this.text}`
  }
  toJSON(): string {
    return this[inspect.custom]()
  }
}

const isObject = (v: unknown): v is object => typeof v === 'object' && v !== null

const BOXED = new Map<unknown, (v: unknown) => boolean>([
  [Number, (v) => typeof v === 'number'],
  [String, (v) => typeof v === 'string'],
  [Boolean, (v) => typeof v === 'boolean'],
  [BigInt, (v) => typeof v === 'bigint'],
  [Symbol, (v) => typeof v === 'symbol'],
  [Function, (v) => typeof v === 'function'],
  [Object, (v) => typeof v === 'object' && v !== null],
])

const objectContaining = (inverse: boolean) => (subset: object) =>
  new Asymmetric(`ObjectContaining ${short(subset)}`, (a) => isObject(a) && Object.entries(subset).every(([k, e]) => k in a && equals((a as Record<string, unknown>)[k], e)), inverse)
const arrayContaining = (inverse: boolean) => (items: readonly unknown[]) =>
  new Asymmetric(`ArrayContaining ${short(items)}`, (a) => Array.isArray(a) && items.every((e) => a.some((x) => equals(x, e))), inverse)
const stringContaining = (inverse: boolean) => (text: string) => new Asymmetric(`StringContaining ${short(text)}`, (a) => typeof a === 'string' && a.includes(text), inverse)
const stringMatching = (inverse: boolean) => (pattern: string | RegExp) =>
  new Asymmetric(`StringMatching ${short(pattern)}`, (a) => typeof a === 'string' && (typeof pattern === 'string' ? new RegExp(pattern) : pattern).test(a), inverse)

/**
 * Asymmetric matchers return `any` (as in Jest), so they fit inside typed expected values:
 * `const want: User = { id: expect.any(Number), name: 'ada' }`.
 */
export interface ExpectStatic {
  (actual: unknown): Expectation
  /** Anything but `null` and `undefined`. */
  anything(): any
  /** A value of this type: `expect.any(Number)` matches numbers (primitive or boxed), `expect.any(Date)` instances. */
  any(type: abstract new (...args: never[]) => unknown): any
  /** An object with at least these properties, compared with toEqual rules. */
  objectContaining(subset: object): any
  /** An array holding at least these items, in any order. */
  arrayContaining(items: readonly unknown[]): any
  stringContaining(text: string): any
  stringMatching(pattern: string | RegExp): any
  /** A number within `10^-digits / 2` of `n` (default 2 digits), like toBeCloseTo. */
  closeTo(n: number, digits?: number): any
  /** The intent fails unless exactly `n` matchers ran in it, as in Jest: useful when assertions sit in callbacks. */
  assertions(n: number): void
  /** The intent fails unless at least one matcher ran in it. */
  hasAssertions(): void
  /** The inverse forms: `expect.not.objectContaining({ admin: true })`. */
  not: {
    objectContaining(subset: object): any
    arrayContaining(items: readonly unknown[]): any
    stringContaining(text: string): any
    stringMatching(pattern: string | RegExp): any
  }
}

export const expect: ExpectStatic = Object.assign(expectValue, {
  anything: () => new Asymmetric('Anything', (a) => a != null),
  any: (type: abstract new (...args: never[]) => unknown) => {
    if (typeof type !== 'function') throw new TypeError('expect.any() takes a constructor, like Number or Date')
    const primitive = BOXED.get(type)
    return new Asymmetric(`Any<${type.name}>`, (a) => primitive?.(a) || a instanceof type)
  },
  objectContaining: objectContaining(false),
  arrayContaining: arrayContaining(false),
  stringContaining: stringContaining(false),
  stringMatching: stringMatching(false),
  closeTo: (n: number, digits = 2) => new Asymmetric(`CloseTo ${n} (${digits} digits)`, (a) => typeof a === 'number' && Math.abs(n - a) < 10 ** -digits / 2),
  assertions: (n: number) => {
    if (!Number.isInteger(n) || n < 0) throw new TypeError('expect.assertions() takes a whole number')
    counting('expect.assertions').expected = n
  },
  hasAssertions: () => void (counting('expect.hasAssertions').any = true),
  not: {
    objectContaining: objectContaining(true),
    arrayContaining: arrayContaining(true),
    stringContaining: stringContaining(true),
    stringMatching: stringMatching(true),
  },
})

/**
 * The expected value as a diff should show it: a matcher that matched its actual value is replaced by that value, so
 * only real differences are marked.
 */
function shown(expected: unknown, actual: unknown, seen = new WeakSet<object>()): unknown {
  if (expected instanceof Asymmetric) return expected.matches(actual) ? actual : expected
  // Cycles are shown as they are.
  if (!isObject(expected) || !isObject(actual) || seen.has(expected)) return expected
  seen.add(expected)
  if (Array.isArray(expected)) return Array.isArray(actual) ? expected.map((e, i) => shown(e, actual[i], seen)) : expected
  if (Object.getPrototypeOf(expected) !== Object.prototype) return expected
  return Object.fromEntries(Object.entries(expected).map(([k, e]) => [k, shown(e, (actual as Record<string, unknown>)[k], seen)]))
}
