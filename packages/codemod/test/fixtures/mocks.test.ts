import { beforeEach, afterEach, describe, it, expect, vi } from 'vitest'

const shared = vi.fn((n: number) => n + 1)
const service = { read: (key: string) => key }
let read: any

describe('mocks and time', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    read = vi.spyOn(service, 'read')
  })
  afterEach(() => {
    vi.restoreAllMocks()
    vi.useRealTimers()
  })

  it('spies and timer callbacks work', () => {
    const fn = vi.fn((n: number) => n * 2)
    setTimeout(() => fn(3), 20)
    vi.advanceTimersByTime(19)
    expect(fn).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(fn).toHaveBeenCalledTimes(1)
    expect(fn).toHaveBeenCalledWith(3)
    expect(fn).toHaveReturnedWith(6)
    expect(fn.mock.calls).toEqual([[3]])
    expect(fn.mock.calls.length).toBe(1)
    expect(fn.mock.lastCall).toEqual([3])
    expect(shared(2)).toBe(3)
    service.read('hello')
    expect(read).toHaveBeenCalledWith('hello')
    read.mockImplementation(() => 'changed')
    expect(service.read('anything')).toBe('changed')
    vi.restoreAllMocks()
    expect(service.read('original')).toBe('original')
  })

  it('a second intent gets fresh per-test mocks and timers', () => {
    expect(read).not.toHaveBeenCalled()
    const fn = vi.fn()
    setTimeout(fn, 10)
    vi.advanceTimersByTime(10)
    expect(fn).toHaveBeenCalledTimes(1)
    expect(read.mock.calls.length).toBe(0)
  })
})
