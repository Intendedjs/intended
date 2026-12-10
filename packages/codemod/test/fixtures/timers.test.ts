import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

describe('async timers', () => {
  beforeEach(() => { vi.useFakeTimers({ now: 1000 }) })
  afterEach(() => { vi.useRealTimers() })

  it('settles promise chains before timers and between equal deadlines', async () => {
    const seen: string[] = []
    Promise.resolve().then(() => Promise.resolve()).then(() => {
      setTimeout(() => seen.push(`promise:${Date.now()}`), 2)
    })
    setTimeout(() => {
      seen.push(`first:${Date.now()}`)
      Promise.resolve().then(() => Promise.resolve()).then(() => seen.push('chain'))
      setTimeout(() => seen.push(`nested:${Date.now()}`), 2)
    }, 5)
    setTimeout(() => seen.push(`tie:${Date.now()}`), 5)
    await vi.advanceTimersByTimeAsync(10)
    expect(seen).toEqual(['promise:1002', 'first:1005', 'chain', 'tie:1005', 'nested:1007'])
    expect(Date.now()).toBe(1010)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('handles intervals, clears, arguments and nested zero-delay timers', async () => {
    const seen: number[] = []
    const canceled = setTimeout(() => seen.push(-1), 1)
    clearTimeout(canceled)
    const id = setInterval((n: number) => {
      seen.push(n)
      if (seen.length === 3) clearInterval(id)
    }, 3, 7)
    await vi.runAllTimersAsync()
    expect(seen).toEqual([7, 7, 7])
    expect(Date.now()).toBe(1009)
    setTimeout(() => setTimeout(() => seen.push(8), 0), 0)
    await vi.advanceTimersByTimeAsync(0)
    expect(seen).toEqual([7, 7, 7])
    await vi.advanceTimersByTimeAsync(1)
    expect(seen).toEqual([7, 7, 7, 8])
  })

  it('nextAsync starts even without await, then queued advancement completes', async () => {
    const seen: number[] = []
    const done = new Promise<void>((resolve) => {
      setTimeout(() => { seen.push(Date.now()); resolve() }, 4)
    })
    vi.advanceTimersToNextTimerAsync()
    expect(seen).toEqual([])
    await done
    await vi.advanceTimersByTimeAsync(0)
    expect(seen).toEqual([1004])
  })

  it('next fires equal deadlines and pending helpers fire existing timers', async () => {
    const seen: number[] = []
    setTimeout(() => seen.push(1), 2)
    setTimeout(() => seen.push(2), 2)
    setTimeout(() => seen.push(3), 8)
    vi.advanceTimersToNextTimer()
    expect(seen).toEqual([1, 2])
    vi.runOnlyPendingTimers()
    expect(seen).toEqual([1, 2, 3])
    setTimeout(() => seen.push(4), 3)
    setTimeout(() => seen.push(5), 5)
    await vi.runOnlyPendingTimersAsync()
    expect(seen).toEqual([1, 2, 3, 4, 5])
    await vi.advanceTimersToNextTimerAsync()
  })

  it('setSystemTime changes wall time while preserving remaining delays', async () => {
    const seen: number[] = []
    setTimeout(() => seen.push(Date.now()), 10)
    vi.setSystemTime(new Date(2000))
    expect(Date.now()).toBe(2000)
    await vi.advanceTimersByTimeAsync(9)
    expect(seen).toEqual([])
    vi.setSystemTime(3000)
    await vi.advanceTimersByTimeAsync(1)
    expect(seen).toEqual([3001])
    expect(Number(vi.getMockedSystemTime())).toBe(3001)
  })

  it('immediates can be cleared, receive arguments and settle promises', async () => {
    const seen: number[] = []
    const id = setImmediate(() => seen.push(-1))
    clearImmediate(id)
    setImmediate((n: number) => {
      seen.push(n)
      Promise.resolve().then(() => seen.push(2))
    }, 1)
    setTimeout(() => seen.push(3), 1)
    await vi.runAllTimersAsync()
    expect(seen).toEqual([1, 2, 3])
  })

  it('sync tick and runAll handle repeats and recursive timers', () => {
    let count = 0
    const id = setInterval(() => { count++; if (count === 2) clearInterval(id) }, 2)
    vi.advanceTimersByTime(4)
    expect(count).toBe(2)
    setTimeout(() => setTimeout(() => count++, 2), 1)
    vi.runAllTimers()
    expect(count).toBe(3)
  })

  it('deadline drains defer nested zero-delay timers by one millisecond', () => {
    const seen: number[] = []
    setTimeout(() => setTimeout(() => seen.push(Date.now()), 0), 0)
    vi.advanceTimersToNextTimer()
    expect(seen).toEqual([])
    vi.runAllTimers()
    expect(seen).toEqual([1001])
    setTimeout(() => setTimeout(() => seen.push(Date.now()), 0), 0)
    vi.runAllTimers()
    expect(seen).toEqual([1001, 1002])
  })
})
