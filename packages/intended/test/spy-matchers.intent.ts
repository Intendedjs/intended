import { mock } from 'node:test'
import { intent, expect, AssertionError } from 'intended'
import type { Matchers } from '../src/expect.ts'

const cases: { name: keyof Matchers; args: unknown[]; wrong: unknown[]; once?: boolean }[] = [
  { name: 'toHaveBeenCalled', args: [], wrong: [] },
  { name: 'toHaveBeenCalledTimes', args: [3], wrong: [2] },
  { name: 'toHaveBeenCalledWith', args: [expect.objectContaining({ id: expect.any(Number) })], wrong: [{ id: 9 }] },
  { name: 'toHaveBeenLastCalledWith', args: [{ id: 3 }], wrong: [{ id: 1 }] },
  { name: 'toHaveBeenNthCalledWith', args: [2, { id: 2 }], wrong: [2, { id: 1 }] },
  { name: 'toHaveBeenCalledOnce', args: [], wrong: [], once: true },
  { name: 'toHaveReturned', args: [], wrong: [] },
  { name: 'toHaveReturnedTimes', args: [2], wrong: [3] },
  { name: 'toHaveReturnedWith', args: [expect.objectContaining({ id: expect.any(Number) })], wrong: [{ id: 9 }] },
  { name: 'toHaveLastReturnedWith', args: [undefined], wrong: [{ id: 1 }] },
  { name: 'toHaveNthReturnedWith', args: [1, { id: expect.any(Number) }], wrong: [2, undefined] },
]
// Jest's older names behave exactly like the matchers they stand for.
const aliases = { toBeCalled: 'toHaveBeenCalled', toBeCalledTimes: 'toHaveBeenCalledTimes', toBeCalledWith: 'toHaveBeenCalledWith', lastCalledWith: 'toHaveBeenLastCalledWith', nthCalledWith: 'toHaveBeenNthCalledWith', toReturn: 'toHaveReturned', toReturnTimes: 'toHaveReturnedTimes', toReturnWith: 'toHaveReturnedWith', lastReturnedWith: 'toHaveLastReturnedWith', nthReturnedWith: 'toHaveNthReturnedWith' } as const
for (const [alias, name] of Object.entries(aliases)) cases.push({ ...cases.find((c) => c.name === name)!, name: alias as keyof Matchers })

for (const shape of ['node', 'jest'] as const) {
  intent.each(cases)(`${shape} spies: $name supports positive and negated assertions`)
    .then('matching, mismatching and non-spy values behave correctly', ({ name, args, wrong, once }, t) => {
      const fn = t.mock.fn((arg: { id: number }) => {
        if (arg.id === 2) throw new Error('no')
        return arg.id === 1 ? arg : undefined
      })
      fn({ id: 1 })
      if (!once) {
        try { fn({ id: 2 }) } catch {}
        fn({ id: 3 })
      }
      const spy = shape === 'node' ? fn : { mock: {
        calls: once ? [[{ id: 1 }]] : [[{ id: 1 }], [{ id: 2 }], [{ id: 3 }]],
        results: once ? [{ type: 'return', value: { id: 1 } }] : [{ type: 'return', value: { id: 1 } }, { type: 'throw', value: new Error('no') }, { type: 'return', value: undefined }],
      } }
      const empty = shape === 'node' ? mock.fn() : { mock: { calls: [], results: [] } }
      const nonmatch = ['toHaveBeenCalled', 'toHaveReturned', 'toHaveBeenCalledOnce', 'toBeCalled', 'toReturn'].includes(name) ? empty : spy
      const call = (value: unknown, not: boolean, values: unknown[]) =>
        ((not ? expect(value).not : expect(value))[name] as (...args: unknown[]) => void)(...values)
      call(spy, false, args)
      call(nonmatch, true, wrong)
      expect(() => call(spy, true, args)).toThrow(AssertionError)
      expect(() => call(nonmatch, false, wrong)).toThrow(AssertionError)
      expect(() => call({}, false, args)).toThrow('expected a spy')
      expect(() => call({}, true, args)).toThrow('expected a spy')
    })
}

intent('spy failures show the expected arguments, actual call and diff', () => {
  const fn = mock.fn((value: unknown) => value)
  fn({ id: 1, name: 'bob' })
  try {
    expect(fn).toHaveBeenLastCalledWith({ id: expect.any(Number), name: 'ada' })
  } catch (error) {
    expect(error).toBeInstanceOf(AssertionError)
    const failure = error as AssertionError
    expect(failure.message).toContain('last called with')
    expect(failure.expected).toContain('ada')
    expect(failure.actual).toContain('bob')
    expect(failure.diff).toContain("-     name: 'ada'")
    expect(failure.diff).not.toContain('Any<Number>')
    return
  }
  throw new Error('expected a mismatch')
})

intent('return positions count calls, including throws and incomplete results', () => {
  const spy = { mock: { calls: [[], [], []], results: [{ type: 'return', value: 1 }, { type: 'throw', value: new Error('no') }, { type: 'incomplete', value: undefined }] } }
  expect(spy).toHaveReturnedTimes(1)
  expect(spy).not.toHaveLastReturnedWith(undefined)
  expect(spy).not.toHaveNthReturnedWith(2, undefined)
  expect(spy).not.toHaveNthReturnedWith(3, undefined)
  expect(spy).not.toHaveNthReturnedWith(4, undefined)
  expect(spy).not.toHaveBeenNthCalledWith(4)
  expect({ mock: { calls: [], results: [] } }).not.toHaveLastReturnedWith(undefined)
  expect(() => expect(spy).toHaveBeenNthCalledWith(0)).toThrow('positive integer')
  expect(() => expect(spy).toHaveNthReturnedWith(1.5, 1)).toThrow('positive integer')
  expect(() => expect(spy).toHaveReturnedTimes(-1)).toThrow('non-negative integer')
})

intent('node method spies expose the same calls and returns', (_, t) => {
  const object = { get: (id: number) => ({ id }) }
  const fn = t.mock.method(object, 'get')
  object.get(7)
  expect(fn).toHaveBeenCalledOnce()
  expect(fn).toHaveBeenCalledWith(7)
  expect(fn).toHaveReturnedWith({ id: 7 })
})
