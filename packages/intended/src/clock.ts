import { syncBuiltinESMExports } from 'node:module'
import type { MockTimers, MockTimersOptions } from 'node:test'
import timers from 'node:timers'
import promises from 'node:timers/promises'

// Capture before any intent can install a clock, including the module exports Node replaces.
const realInterval = timers.setInterval
const realClearInterval = timers.clearInterval
const realImmediate = timers.setImmediate
const flush = () => new Promise<void>((resolve) => realImmediate(resolve))
const limit = 10_000
type TimerAPI = Exclude<MockTimersOptions['apis'][number], 'Date'>
type Handle = ReturnType<typeof timers.setTimeout>
type Timer = { key: Handle; handle: Handle; api: TimerAPI; at: number; period?: number; order: number; fn: (...args: unknown[]) => void; args: unknown[]; cancel?: () => void }
let installedClock: Clock | undefined

export interface ClockOptions {
  /** Wall time at installation. Defaults to Date.now(). */
  now?: number | Date
  /** Node MockTimers APIs to replace. Defaults to all four supported APIs. */
  apis?: MockTimersOptions['apis']
  /** Advance on a real interval, every 20 ms for true, or every specified number of ms. */
  advanceWithRealTime?: boolean | number
}

/** An intent's fake clock, backed by its Node MockTimers. Restored after intent cleanups. */
export class Clock {
  private timers: MockTimers
  private installed = false
  private time = 0
  private wall = 0
  private order = 0
  private entries = new Map<Handle, Timer>()
  private restores: Array<() => void> = []
  private interval?: ReturnType<typeof realInterval>
  private native = new Map<TimerAPI, { set: (fn: () => void, ms?: number) => Handle; clear: (handle: Handle) => void }>()
  private duringAdvance = false
  private generation = 0
  private tail: Promise<void> = Promise.resolve()
  private fired = 0

  constructor(timers: MockTimers) { this.timers = timers }

  /** Install once per intent, or uninstall before installing again. Also replaces Node timer module exports. */
  install(options: ClockOptions = {}): void {
    if (this.installed) throw new Error('clock is already installed')
    if (installedClock) throw new Error('another clock is already installed; use fake clocks in serial intents')
    const advance = options.advanceWithRealTime ?? false
    const step = advance === true ? 20 : advance === false ? 0 : advance
    if (typeof step !== 'number' || !Number.isFinite(step) || step < 0 || advance !== false && step === 0) throw new RangeError('advanceWithRealTime must be a positive number or boolean')
    this.wall = +(options.now ?? Date.now())
    const apis = options.apis ?? ['setTimeout', 'setInterval', 'setImmediate', 'Date']
    this.timers.enable({ apis, now: this.wall })
    this.installed = true
    installedClock = this
    this.time = 0
    const patch = (object: object, key: string, value: unknown) => {
      const descriptor = Object.getOwnPropertyDescriptor(object, key)!
      Object.defineProperty(object, key, { ...descriptor, value })
      this.restores.push(() => Object.defineProperty(object, key, descriptor))
    }
    for (const api of new Set(apis)) {
      if (api === 'Date') continue
      const clear = api.replace('set', 'clear') as 'clearTimeout' | 'clearInterval' | 'clearImmediate'
      // Rearm intervals explicitly so an async advance can yield between equal deadlines.
      const set = timers[api] as (fn: () => void, ms?: number) => Handle
      this.native.set(api, { set, clear: timers[clear] as (handle: Handle) => void })
      const schedule = (fn: (...args: unknown[]) => void, ms?: number, ...args: unknown[]) => this.schedule(api, fn, ms, args)
      const setter = api === 'setImmediate' ? (fn: (...args: unknown[]) => void, ...args: unknown[]) => schedule(fn, 0, ...args) : schedule
      for (const object of [globalThis, timers]) {
        patch(object, api, setter)
        patch(object, clear, (handle: Handle) => this.clear(handle))
      }
      if (api === 'setInterval') {
        const clock = this
        patch(promises, api, async function* (ms: number = 1, value?: unknown, options?: timers.TimerOptions) {
          clock.checkSignal(options)
          let count = 0
          let wake: (() => void) | undefined
          const id = clock.schedule(api, () => { count++; wake?.() }, ms, [])
          const abort = () => wake?.()
          options?.signal?.addEventListener('abort', abort, { once: true })
          clock.entries.get(id)!.cancel = () => options?.signal?.removeEventListener('abort', abort)
          try {
            for (;;) {
              if (!count) await new Promise<void>((resolve) => { wake = resolve })
              clock.checkSignal(options)
              count--
              yield value
            }
          } finally {
            clock.clear(id)
            options?.signal?.removeEventListener('abort', abort)
          }
        })
      } else {
        const promise = (ms: number, value: unknown, options?: timers.TimerOptions) => new Promise((resolve, reject) => {
          this.checkSignal(options)
          const abort = () => { this.clear(id); reject(this.abortError(options!.signal!)) }
          const id = this.schedule(api, () => {
            options?.signal?.removeEventListener('abort', abort)
            resolve(value)
          }, ms, [])
          options?.signal?.addEventListener('abort', abort, { once: true })
          this.entries.get(id)!.cancel = () => options?.signal?.removeEventListener('abort', abort)
        })
        patch(promises, api, api === 'setImmediate' ? (value?: unknown, options?: timers.TimerOptions) => promise(0, value, options) : promise)
      }
    }
    syncBuiltinESMExports()
    if (step) this.interval = realInterval(() => { if (!this.duringAdvance) this.tick(step) }, step)
  }

  /** Fire due timers in deadline/creation order, each seeing its own deadline as now, including nested timers in the window. */
  tick(ms: number): void {
    this.check()
    this.duration(ms)
    this.advanceTo(this.time + ms)
  }

  /** Fire due timers in deadline/creation order, yielding a real macrotask before and between callbacks. */
  tickAsync(ms: number): Promise<void> {
    this.duration(ms)
    return this.enqueue(async (active) => {
      const end = this.time + ms
      while (active()) {
        const timer = this.first()
        if (!timer || timer.at > end) break
        this.move(Math.max(this.time, timer.at))
        this.fire(timer)
        await flush()
      }
      if (active()) this.move(end)
    })
  }

  /** Fire the earliest deadline, including all timers already scheduled at that deadline. */
  next(): void { this.drain(false) }
  /** Like next(), with promise continuations settled before and between callbacks. Safe to start without awaiting. */
  nextAsync(): Promise<void> { return this.enqueue((active) => this.drainAsync(false, active)) }
  /** Drain recursively scheduled timers. Throws after 10,000 callbacks. */
  runAll(): void { this.drain(true) }
  /** Drain recursively scheduled timers and promise continuations. Throws after 10,000 callbacks. */
  runAllAsync(): Promise<void> { return this.enqueue((active) => this.drainAsync(true, active)) }
  /** Advance to the last deadline pending at the call, firing everything due by then (Vitest's runOnlyPendingTimers). */
  runOnlyPending(): void {
    this.check()
    const last = this.last()
    if (last !== undefined) this.advanceTo(last)
  }
  /** Like runOnlyPending(), with promise continuations settled before and between callbacks. */
  runOnlyPendingAsync(): Promise<void> {
    this.check()
    const last = this.last()
    return last === undefined ? Promise.resolve() : this.tickAsync(last - this.time)
  }

  /** Change wall time without firing timers or changing how long they have left to wait. */
  setTime(value: number | Date): void {
    this.check()
    const wall = +value
    if (!Number.isFinite(wall) || wall < 0) throw new RangeError('time must be a finite nonnegative number or Date')
    this.timers.setTime(wall)
    this.wall = wall
    for (const timer of this.entries.values()) {
      this.native.get(timer.api)!.clear(timer.handle)
      this.arm(timer)
    }
  }
  /** Current fake wall time in milliseconds, even when Date was not selected. */
  now(): number { this.check(); return this.wall }
  /** Number of pending timers, counting an interval once. */
  pending(): number { this.check(); return this.entries.size }
  /** Restore globals and module exports, cancel pending advances, and stop real-time advancement. Idempotent. */
  uninstall(): void {
    if (!this.installed) return
    realClearInterval(this.interval)
    this.interval = undefined
    this.generation++
    this.duringAdvance = false
    for (const restore of this.restores.reverse()) restore()
    this.restores = []
    for (const timer of this.entries.values()) timer.cancel?.()
    this.entries.clear()
    this.native.clear()
    this.timers.reset()
    syncBuiltinESMExports()
    this.installed = false
    installedClock = undefined
    this.tail = Promise.resolve()
  }

  private check() { if (!this.installed) throw new Error('clock is not installed') }
  private duration(ms: number) { if (!Number.isFinite(ms) || ms < 0) throw new RangeError('duration must be a finite nonnegative number') }
  private abortError(signal: AbortSignal) { return Object.assign(new Error('The operation was aborted', { cause: signal.reason }), { name: 'AbortError', code: 'ABORT_ERR' }) }
  private checkSignal(options?: timers.TimerOptions) {
    if (options !== undefined && (typeof options !== 'object' || options === null)) throw new TypeError('options must be an object')
    if (options?.signal !== undefined && !(options.signal instanceof AbortSignal)) throw new TypeError('signal must be an AbortSignal')
    if (options?.signal?.aborted) throw this.abortError(options.signal)
  }
  private schedule(api: TimerAPI, fn: Timer['fn'], ms: number | undefined, args: unknown[]): Handle {
    this.check()
    if (typeof fn !== 'function') throw new TypeError('callback must be a function')
    const value = typeof ms === 'number' ? ms : parseInt(String(ms), 10)
    const delay = Number.isFinite(value) ? Math.max(0, Math.trunc(value > 2_147_483_647 ? 1 : value)) : 0
    const timer = { api, at: this.time + Math.max(delay, this.duringAdvance ? 1 : 0), period: api === 'setInterval' ? Number.isFinite(value) ? delay : 1 : undefined, order: this.order++, fn, args } as Timer
    this.arm(timer)
    timer.key = timer.handle
    this.entries.set(timer.key, timer)
    return timer.key
  }
  private arm(timer: Timer) {
    timer.handle = this.native.get(timer.api)!.set(() => this.fire(timer), Math.max(0, timer.at - this.time))
  }
  private clear(handle: Handle) {
    const timer = this.entries.get(handle)
    if (!timer) return
    this.native.get(timer.api)!.clear(timer.handle)
    timer.cancel?.()
    this.entries.delete(handle)
  }
  private fire(timer: Timer) {
    if (!this.entries.has(timer.key)) return
    if (++this.fired > limit) throw new Error(`Aborting after ${limit} timers, assuming an infinite loop`)
    this.native.get(timer.api)!.clear(timer.handle)
    // A re-armed interval queues behind timers already waiting for the same deadline, as in Vitest.
    if (timer.period !== undefined) { timer.at += timer.period; timer.order = this.order++; this.arm(timer) }
    else { timer.cancel?.(); this.entries.delete(timer.key) }
    Reflect.apply(timer.fn, timer.key, timer.args)
  }
  private first(): Timer | undefined {
    let first: Timer | undefined
    for (const timer of this.entries.values()) if (!first || timer.at < first.at || timer.at === first.at && timer.order < first.order) first = timer
    return first
  }
  private last(): number | undefined {
    let last: number | undefined
    for (const timer of this.entries.values()) if (last === undefined || timer.at > last) last = timer.at
    return last
  }
  private advanceTo(end: number) {
    this.fired = 0
    const advancing = this.duringAdvance
    this.duringAdvance = true
    try {
      for (;;) {
        const timer = this.first()
        if (!timer || timer.at > end) break
        this.move(Math.max(this.time, timer.at))
        this.fire(timer)
      }
      this.move(Math.max(this.time, end))
    } finally { this.duringAdvance = this.installed && advancing }
  }
  private move(time: number) {
    this.wall += time - this.time
    this.time = time
    this.timers.setTime(this.wall)
  }
  private drain(all: boolean) {
    this.check()
    this.fired = 0
    const end = all ? Infinity : this.first()?.at ?? -Infinity
    const advancing = this.duringAdvance
    this.duringAdvance = true
    try {
      for (;;) {
        const timer = this.first()
        if (!timer || timer.at > end) break
        this.move(Math.max(this.time, timer.at))
        this.fire(timer)
      }
    } finally { this.duringAdvance = this.installed && advancing }
  }
  private async drainAsync(all: boolean, active: () => boolean) {
    const end = all ? Infinity : this.first()?.at ?? -Infinity
    while (active()) {
      const timer = this.first()
      if (!timer || timer.at > end) break
      this.move(Math.max(this.time, timer.at))
      this.fire(timer)
      await flush()
    }
  }
  private enqueue(run: (active: () => boolean) => Promise<void>): Promise<void> {
    this.check()
    const generation = this.generation
    const active = () => this.installed && this.generation === generation
    const result = this.tail.then(async () => {
      await flush()
      if (!active()) return
      this.fired = 0
      this.duringAdvance = true
      try { await run(active) } finally { if (active()) this.duringAdvance = false }
    })
    this.tail = result.catch(() => {})
    // Keep serialization alive without swallowing errors from the public promise.
    return result.then(() => {})
  }
}
