import { intent, expect, feature, AssertionError } from 'intended'
import { diffLines } from '../src/diff.ts'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { runEvents, tempProject } from './helpers.ts'

/** Runs an assertion and returns the AssertionError it throws. */
const failureOf = (fn: () => void): AssertionError => {
  try {
    fn()
  } catch (e) {
    if (e instanceof AssertionError) return e
    throw e
  }
  throw new Error('expected the assertion to fail')
}

feature('Matchers', () => {
  intent.each([
    { name: 'toBe', pass: () => expect(1).toBe(1), fail: () => expect(1).toBe(2) },
    { name: 'toEqual', pass: () => expect({ a: [1, { b: 2 }], u: undefined }).toEqual({ a: [1, { b: 2 }] }), fail: () => expect({ a: 1 }).toEqual({ a: 2 }) },
    { name: 'toStrictEqual', pass: () => expect({ a: 1 }).toStrictEqual({ a: 1 }), fail: () => expect({ a: 1, u: undefined }).toStrictEqual({ a: 1 }) },
    { name: 'toMatchObject', pass: () => expect({ a: 1, b: { c: 2, d: 3 } }).toMatchObject({ b: { c: 2 } }), fail: () => expect({ a: 1 }).toMatchObject({ a: 2 }) },
    { name: 'toContain', pass: () => expect([1, { x: 1 }]).toContain({ x: 1 }), fail: () => expect('abc').toContain('z') },
    { name: 'toContainEqual', pass: () => expect([{ id: 1 }, { id: 2 }]).toContainEqual({ id: 2 }), fail: () => expect([{ id: 1 }]).toContainEqual({ id: 2 }) },
    { name: 'toHaveLength', pass: () => expect('abc').toHaveLength(3), fail: () => expect([]).toHaveLength(1) },
    { name: 'toHaveProperty', pass: () => expect({ a: { b: 1 } }).toHaveProperty('a.b', 1), fail: () => expect({ a: {} }).toHaveProperty(['a', 'b']) },
    { name: 'toMatch', pass: () => expect('hello').toMatch(/ell/), fail: () => expect('hello').toMatch('xyz') },
    { name: 'toBeTypeOf', pass: () => expect(null).toBeTypeOf('object'), fail: () => expect(null).toBeTypeOf('null') },
    { name: 'toThrowError', pass: () => expect(() => { throw new TypeError('bad') }).toThrowError(TypeError), fail: () => expect(() => {}).toThrowError() },
    { name: 'toBeInstanceOf', pass: () => expect(new TypeError()).toBeInstanceOf(Error), fail: () => expect({}).toBeInstanceOf(Error) },
    { name: 'toBeTruthy', pass: () => expect(1).toBeTruthy(), fail: () => expect(0).toBeTruthy() },
    { name: 'toBeFalsy', pass: () => expect('').toBeFalsy(), fail: () => expect('x').toBeFalsy() },
    { name: 'toBeNull', pass: () => expect(null).toBeNull(), fail: () => expect(undefined).toBeNull() },
    { name: 'toBeUndefined', pass: () => expect(undefined).toBeUndefined(), fail: () => expect(null).toBeUndefined() },
    { name: 'toBeDefined', pass: () => expect(0).toBeDefined(), fail: () => expect(undefined).toBeDefined() },
    { name: 'toBeNaN', pass: () => expect(Number.NaN).toBeNaN(), fail: () => expect(1).toBeNaN() },
    { name: 'toBeCloseTo', pass: () => expect(0.1 + 0.2).toBeCloseTo(0.3), fail: () => expect(0.31).toBeCloseTo(0.3, 3) },
    { name: 'toBeGreaterThan', pass: () => expect(2).toBeGreaterThan(1), fail: () => expect(1).toBeGreaterThan(1) },
    { name: 'toBeGreaterThanOrEqual', pass: () => expect(1).toBeGreaterThanOrEqual(1), fail: () => expect(0).toBeGreaterThanOrEqual(1) },
    { name: 'toBeLessThan', pass: () => expect(1n).toBeLessThan(2n), fail: () => expect(2).toBeLessThan(1) },
    { name: 'toBeLessThanOrEqual', pass: () => expect(1).toBeLessThanOrEqual(1), fail: () => expect(2).toBeLessThanOrEqual(1) },
    { name: 'toThrow', pass: () => expect(() => { throw new RangeError('out of range') }).toThrow(/range/), fail: () => expect(() => {}).toThrow() },
  ])('$name passes and fails correctly')
    .then('the passing case passes', ({ pass }) => pass())
    .and('the failing case throws an AssertionError', ({ fail }) => expect(fail).toThrow(AssertionError))

  intent('.not inverts a matcher')
    .then('not.toBe passes for different values', () => expect(1).not.toBe(2))
    .and('not.toBe fails for the same value', () => expect(() => expect(1).not.toBe(1)).toThrow('expected 1 not to be 1'))

  intent('toThrow matches by message, RegExp, class and subset')
    .given('a thrower', () => ({
      thrower: () => {
        throw Object.assign(new TypeError('bad input'), { code: 'E_BAD' })
      },
    }))
    .then('string', ({ thrower }) => expect(thrower).toThrow('bad'))
    .and('RegExp', ({ thrower }) => expect(thrower).toThrow(/input$/))
    .and('class', ({ thrower }) => expect(thrower).toThrow(TypeError))
    .and('subset', ({ thrower }) => expect(thrower).toThrow({ code: 'E_BAD' }))
    .and('mismatch fails', ({ thrower }) => expect(() => expect(thrower).toThrow(RangeError)).toThrow(AssertionError))
})

feature('Async matchers', () => {
  intent('resolves and rejects')
    .then('resolves.toBe', () => expect(Promise.resolve(3)).resolves.toBe(3))
    .and('rejects.toThrow', () => expect(Promise.reject(new Error('nope'))).rejects.toThrow('nope'))
    .and('rejects.toThrowError', () => expect(Promise.reject(new Error('nope'))).rejects.toThrowError('nope'))
    .and('rejects.not.toThrowError', () => expect(Promise.reject(new TypeError('nope'))).rejects.not.toThrowError(RangeError))
    .and('toThrowError.not', () => expect(() => {}).not.toThrowError())
    .and('toBeTypeOf.not', () => expect(1).not.toBeTypeOf('string'))
    .and('rejects.toBeInstanceOf sees the reason', () => expect(Promise.reject(new TypeError('x'))).rejects.toBeInstanceOf(TypeError))
    .and('rejects on a resolving promise fails', () => expect(expect(Promise.resolve(1)).rejects.toThrow()).rejects.toThrow('expected promise to reject'))
    .and('functions returning promises work', () => expect(async () => 5).resolves.toBe(5))
})

feature('Diffs', () => {
  intent('toEqual failures carry expected, actual and a line diff')
    .when('comparing nested objects', () => ({
      error: failureOf(() => expect({ name: 'ann', roles: ['admin'], age: 30 }).toEqual({ name: 'ann', roles: ['user'], age: 30 })),
    }))
    .then('expected and actual are one-line renderings', ({ error }) => {
      expect(error.expected).toBe("{ name: 'ann', roles: [ 'user' ], age: 30 }")
      expect(error.actual).toBe("{ name: 'ann', roles: [ 'admin' ], age: 30 }")
    })
    .and('the diff shows only the changed line with context', ({ error }) =>
      expect(error.diff).toBe(["  {", "    age: 30,", "    name: 'ann',", "    roles: [", "-     'user'", "+     'admin'", "    ]", "  }"].join('\n')),
    )

  intent('toMatchObject diffs only the keys that were asked for')
    .when('matching a subset', () => ({ error: failureOf(() => expect({ id: 1, noise: 'x'.repeat(50), status: 'open' }).toMatchObject({ status: 'closed' })) }))
    .then('noise is not in the diff', ({ error }) => expect(error.diff).not.toContain('noise'))

  intent('toBe on equal objects explains the reference mismatch')
    .when('comparing two equal objects by reference', () => ({ error: failureOf(() => expect({ a: 1 }).toBe({ a: 1 })) }))
    .then('the message suggests toEqual', ({ error }) => expect(error.message).toContain('use toEqual'))

  intent('long unchanged runs are collapsed', () => {
    const a = Array.from({ length: 30 }, (_, i) => `line ${i}`)
    const b = a.map((l, i) => (i === 15 ? 'changed' : l))
    const diff = diffLines(a.join('\n'), b.join('\n'))
    expect(diff.split('\n')).toEqual(['  …', '  line 12', '  line 13', '  line 14', '- line 15', '+ changed', '  line 16', '  line 17', '  line 18', '  …'])
  })
})

feature('Equality', () => {
  intent('toEqual handles Maps, Sets, Dates and cycles')
    .then('Maps', () => expect(new Map([[1, { a: 1 }]])).toEqual(new Map([[1, { a: 1 }]])))
    .and('Sets', () => expect(new Set([{ a: 1 }])).toEqual(new Set([{ a: 1 }])))
    .and('Dates', () => expect(new Date(5)).not.toEqual(new Date(6)))
    .and('cycles', () => {
      const a: Record<string, unknown> = { n: 1 }
      a.self = a
      const b: Record<string, unknown> = { n: 1 }
      b.self = b
      expect(a).toEqual(b)
    })
    .and('class instances equal plain objects (prototype ignored)', () => {
      class P {
        x = 1
      }
      expect(new P()).toEqual({ x: 1 })
      expect(new P()).not.toStrictEqual({ x: 1 })
    })
})

feature('Asymmetric matchers', () => {
  intent.each([
    { name: 'anything', pass: () => expect({ a: 0 }).toEqual({ a: expect.anything() }), fail: () => expect({ a: null }).toEqual({ a: expect.anything() }) },
    { name: 'any(Number)', pass: () => expect([1, new Number(2)]).toEqual([expect.any(Number), expect.any(Number)]), fail: () => expect(['1']).toEqual([expect.any(Number)]) },
    { name: 'any(class)', pass: () => expect({ at: new Date(0) }).toEqual({ at: expect.any(Date) }), fail: () => expect({ at: '1970' }).toEqual({ at: expect.any(Date) }) },
    {
      name: 'objectContaining',
      pass: () => expect({ user: { id: 1, name: 'ada', tags: ['x'] } }).toEqual({ user: expect.objectContaining({ name: 'ada', tags: ['x'] }) }),
      fail: () => expect({ user: { id: 1 } }).toEqual({ user: expect.objectContaining({ name: 'ada' }) }),
    },
    { name: 'arrayContaining', pass: () => expect([3, 1, 2]).toEqual(expect.arrayContaining([2, 3])), fail: () => expect([1]).toEqual(expect.arrayContaining([1, 2])) },
    { name: 'stringContaining', pass: () => expect({ msg: 'order 7 paid' }).toMatchObject({ msg: expect.stringContaining('paid') }), fail: () => expect('x').toEqual(expect.stringContaining('y')) },
    { name: 'stringMatching', pass: () => expect(['id-42']).toEqual([expect.stringMatching(/^id-\d+$/)]), fail: () => expect(['id-x']).toEqual([expect.stringMatching('^id-\\d+$')]) },
    { name: 'closeTo', pass: () => expect({ total: 0.1 + 0.2 }).toEqual({ total: expect.closeTo(0.3) }), fail: () => expect({ total: 0.31 }).toEqual({ total: expect.closeTo(0.3, 3) }) },
    { name: 'not.objectContaining', pass: () => expect({ role: 'user' }).toEqual(expect.not.objectContaining({ role: 'admin' })), fail: () => expect({ role: 'admin' }).toEqual(expect.not.objectContaining({ role: 'admin' })) },
    { name: 'not.arrayContaining', pass: () => expect([1, 2]).toEqual(expect.not.arrayContaining([3])), fail: () => expect([1, 3]).toEqual(expect.not.arrayContaining([3])) },
  ])('expect.$name matches and mismatches correctly')
    .then('the matching case passes', ({ pass }) => pass())
    .and('the mismatching case throws an AssertionError', ({ fail }) => expect(fail).toThrow(AssertionError))

  intent('they work wherever values are compared', () => {
    expect([{ id: 7, at: new Date() }]).toContainEqual({ id: 7, at: expect.any(Date) })
    expect({ a: { b: 'xyz' } }).toHaveProperty('a.b', expect.stringContaining('y'))
    expect(() => {
      throw Object.assign(new Error('nope'), { code: 'E42' })
    }).toThrow({ code: expect.stringMatching(/^E\d+$/) })
    expect({ id: 1, name: 'ada' }).toStrictEqual({ id: expect.any(Number), name: 'ada' })
    expect({ id: 1 }).not.toEqual({ id: expect.any(String) })
  })

  intent('a typed expected value can hold them, as in Jest', () => {
    type User = { id: number; name: string; created: Date }
    const want: User = { id: expect.any(Number), name: 'ada', created: expect.any(Date) }
    expect({ id: 3, name: 'ada', created: new Date() }).toEqual(want)
  })

  intent('a failing diff marks only real differences, and matchers read clearly')
    .when('comparing with one matcher satisfied and one value wrong', () => ({
      error: failureOf(() => expect({ id: 12, name: 'bob', at: new Date(0) }).toEqual({ id: expect.any(Number), name: 'ada', at: expect.any(Date) })),
    }))
    .then('the satisfied matchers are not in the diff', ({ error }) => expect(error.diff).toBe(diffLines("{\n  at: 1970-01-01T00:00:00.000Z,\n  id: 12,\n  name: 'ada'\n}", "{\n  at: 1970-01-01T00:00:00.000Z,\n  id: 12,\n  name: 'bob'\n}")))
    .and('the message names each matcher', ({ error }) => expect(error.message).toBe("expected value to equal { id: Any<Number>, name: 'ada', at: Any<Date> }"))

  intent('toStrictEqual compares prototypes, undefined properties and holes', () => {
    class Point {
      x = 1
    }
    expect(() => expect(new Point()).toStrictEqual({ x: 1 })).toThrow(AssertionError)
    expect(() => expect({ a: 1, b: undefined }).toStrictEqual({ a: 1 })).toThrow(AssertionError)
    expect(() => expect([, 1]).toStrictEqual([undefined, 1])).toThrow(AssertionError)
    expect({ a: [1, { b: new Date(5) }] }).toStrictEqual({ a: [1, { b: new Date(5) }] })
    expect(new Point()).toEqual({ x: 1 })
  })

  intent('toContainEqual needs a collection, not a string', () => expect(() => expect('abc').toContainEqual('a')).toThrow('to contain an item equal to'))
})

intent('expect.assertions and hasAssertions count the matchers each intent runs, across its steps', async (_, t) => {
  const dir = tempProject(t)
  writeFileSync(join(dir, 'package.json'), '{"type":"module"}')
  writeFileSync(join(dir, 'count.intent.ts'), `import { intent, expect } from 'intended'
const later = (fn: () => void) => new Promise<void>((r) => setTimeout(() => { fn(); r() }, 5))
intent('exact', () => { expect.assertions(2); expect(1).toBe(1); [1].forEach((n) => expect(n).not.toBe(2)) })
intent('across steps').given('setup', () => { expect.assertions(2); expect(1).toBe(1); return {} }).then('check', async () => { await expect(Promise.resolve(1)).resolves.toBe(1) })
intent('too few', async () => { expect.assertions(2); await later(() => expect(1).toBe(1)) })
intent('none', () => { expect.hasAssertions() })
intent('some', () => { expect.hasAssertions(); expect(true).toBe(true) })
// Running together, each intent counts only its own matchers.
intent.concurrent('one of two', async () => { expect.assertions(1); await later(() => expect(1).toBe(1)) })
intent.concurrent('two of two', async () => { expect.assertions(2); await later(() => { expect(1).toBe(1); expect(2).toBe(2) }) })
`)
  writeFileSync(join(dir, 'outside.intent.ts'), "import { expect } from 'intended'\nexpect.assertions(1)\n")
  const run = await runEvents(dir)
  const ends = Object.fromEntries(run.events.filter((e) => e.type === 'intent:end').map((e) => [(e as { title: string }).title, e as { status: string; error?: { message: string } }]))
  expect(Object.fromEntries(Object.entries(ends).map(([k, e]) => [k, e.status]))).toEqual({
    exact: 'passed', 'across steps': 'passed', 'too few': 'failed', none: 'failed', some: 'passed', 'one of two': 'passed', 'two of two': 'passed',
  })
  expect(ends['too few']!.error!.message).toBe('expected 2 assertions to run, but 1 did')
  expect(ends.none!.error!.message).toBe('expected at least one assertion to run, but none did')
  expect(run.events.find((e) => e.type === 'run:error')).toMatchObject({ message: expect.stringContaining('expect.assertions must be called while an intent is running') })
})

intent('matcher views are stable, reusable and do not settle promises until called', async () => {
  const value = expect(3)
  const not = value.not
  const detached = not.toBe
  detached(4)
  expect(value.not).toBe(not)
  value.toBe(3)
  expect(failureOf(() => detached(3)).message).toBe('expected 3 not to be 3')

  let calls = 0
  const promise = expect(() => { calls++; return Promise.resolve(3) })
  const resolves = promise.resolves
  const resolvesNot = resolves.not
  expect(calls).toBe(0)
  expect(promise.resolves).toBe(resolves)
  expect(resolves.not).toBe(resolvesNot)
  await resolves.toBe(3)
  await resolvesNot.toBe(4)
  expect(calls).toBe(2)

  const rejection = expect(() => Promise.reject(new TypeError('example')))
  const rejects = rejection.rejects
  expect(rejection.rejects).toBe(rejects)
  expect(rejects.not).toBe(rejects.not)
  const detachedReject = rejects.toThrow
  await detachedReject('example')
  await rejects.not.toThrow(RangeError)
})

intent('accessing matcher views does not count as an assertion', async () => {
  expect.assertions(3)
  const value = expect(3)
  void value.not
  void value.resolves.not
  void value.rejects.not
  value.toBe(3)
  value.not.toBe(4)
  await expect(Promise.resolve(3)).resolves.toBe(3)
})
