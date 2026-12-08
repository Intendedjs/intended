import { intent, expect, feature, AssertionError } from 'intended'
import { diffLines } from '../src/diff.ts'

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
    { name: 'toHaveLength', pass: () => expect('abc').toHaveLength(3), fail: () => expect([]).toHaveLength(1) },
    { name: 'toHaveProperty', pass: () => expect({ a: { b: 1 } }).toHaveProperty('a.b', 1), fail: () => expect({ a: {} }).toHaveProperty(['a', 'b']) },
    { name: 'toMatch', pass: () => expect('hello').toMatch(/ell/), fail: () => expect('hello').toMatch('xyz') },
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
  ])('$name passes and fails correctly', (it, row) =>
    it
      .then('the passing case passes', () => row.pass())
      .and('the failing case throws an AssertionError', () => expect(row.fail).toThrow(AssertionError)),
  )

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
