import { vi, it, expect } from 'vitest'

it('creation and call records', async () => {
  const empty = vi.fn()
  const impl = vi.fn((n: number) => n + 1)
  const value = vi.fn().mockReturnValue(3)
  const implementation = vi.fn().mockImplementation(() => 4)
  const resolved = vi.fn().mockResolvedValue(5)
  const rejected = vi.fn().mockRejectedValue(new Error('no'))
  let current = { n: 1 }
  const captured = vi.fn().mockReturnValue(current)
  current = { n: 2 }
  expect(captured()).toEqual({ n: 1 })
  expect(empty()).toBeUndefined()
  expect(impl(1)).toBe(2)
  expect(value()).toBe(3)
  expect(implementation()).toBe(4)
  expect(await resolved()).toBe(5)
  await expect(rejected()).rejects.toThrow('no')
  expect(impl.mock.calls).toEqual([[1]])
  expect(impl.mock.calls[0][0]).toBe(1)
  expect(impl.mock.calls.length).toBe(1)
  expect(impl.mock.lastCall).toEqual([1])
})

it('standalone changes', () => {
  const obj = { method: () => 1 }
  const spy = vi.spyOn(obj, 'method')
  spy.mockImplementation(() => 2)
  expect(obj.method()).toBe(2)
  spy.mockReturnValue(3)
  expect(obj.method()).toBe(3)
  spy.mockClear()
  expect(spy.mock.calls).toEqual([])
  const once = vi.fn(() => 0)
  once.mockImplementationOnce(() => 4)
  expect(once()).toBe(4)
  expect(once()).toBe(0)
  const returnOnce = vi.fn(() => 0)
  returnOnce.mockReturnValueOnce(5)
  expect(returnOnce()).toBe(5)
  expect(returnOnce()).toBe(0)
})
