import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import timers, { setTimeout as moduleTimeout, setInterval as moduleInterval, setImmediate as moduleImmediate } from 'node:timers'
import promises, { setTimeout as sleep, setInterval as repeat, setImmediate as immediate } from 'node:timers/promises'
import { intent, expect } from 'intended'
import { Clock } from '../src/clock.ts'
import { finalEnd, runEvents, tempProject } from './helpers.ts'

const realSleep = promises.setTimeout

intent('clock tracks Node module exports and promise timers, including abort and async intervals', async (_, t) => {
  t.clock.install({ now: 100 })
  const seen: string[] = []
  moduleTimeout(() => seen.push('timeout'), 2)
  const id = moduleInterval(() => seen.push('interval'), 3)
  moduleImmediate(() => seen.push('immediate'))
  const controller = new AbortController()
  const aborted = sleep(5, 'canceled', { signal: controller.signal }).catch((error) => error)
  controller.abort('stop')
  const result = sleep(4, 'result')
  const ready = immediate('ready')
  const iterator = repeat(2, 'iteration')
  const iteration = iterator.next()
  expect(t.clock.pending()).toBe(6)
  await t.clock.tickAsync(4)
  expect(seen).toEqual(['immediate', 'timeout', 'interval'])
  expect(await result).toBe('result')
  expect(await ready).toBe('ready')
  expect(await iteration).toEqual({ value: 'iteration', done: false })
  expect(await iterator.next()).toEqual({ value: 'iteration', done: false })
  await iterator.return!()
  timers.clearInterval(id)
  expect(await aborted).toMatchObject({ name: 'AbortError', code: 'ABORT_ERR', cause: 'stop' })
  expect(t.clock.pending()).toBe(0)
  expect(Date.now()).toBe(104)
})

// Expected values are Vitest 5.1's for the same calls (vi.runOnlyPendingTimers, vi.advanceTimersByTime).
intent('runOnlyPending advances to the last pending deadline, firing nested timers and repeats on the way', async (_, t) => {
  for (const async of [false, true]) {
    t.clock.install({ now: 0 })
    const seen: string[] = []
    setInterval(() => seen.push('interval'), 2)
    setTimeout(() => { seen.push('outer'); setTimeout(() => seen.push('inner'), 1) }, 3)
    setTimeout(() => seen.push('last'), 10)
    if (async) await t.clock.runOnlyPendingAsync()
    else t.clock.runOnlyPending()
    expect(seen).toEqual(['interval', 'outer', 'interval', 'inner', 'interval', 'interval', 'last', 'interval'])
    expect(t.clock.pending()).toBe(1)
    expect(t.clock.now()).toBe(10)
    t.clock.uninstall()
  }
})

intent('sync tick fires each timer at its own deadline, nested timers included, and setTime preserves delays', (_, t) => {
  t.clock.install({ now: 100 })
  const seen: number[] = []
  const id = setInterval(() => seen.push(Date.now()), 2)
  t.clock.tick(5)
  expect(seen).toEqual([102, 104])
  clearInterval(id)
  setTimeout(() => { seen.push(Date.now()); setTimeout(() => seen.push(Date.now()), 2) }, 3)
  t.clock.tick(5)
  expect(seen).toEqual([102, 104, 108, 110])
  expect(t.clock.now()).toBe(110)
  setTimeout(() => seen.push(Date.now()), 10)
  t.clock.setTime(new Date(1000))
  t.clock.tick(9)
  expect(seen).toHaveLength(4)
  t.clock.tick(1)
  expect(seen.at(-1)).toBe(1010)
  setImmediate(() => seen.push(0))
  t.clock.tick(0)
  expect(seen.at(-1)).toBe(0)
})

intent('all drain helpers have a loop limit for infinite intervals', async (_, t) => {
  for (const async of [false, true]) {
    t.clock.install({ now: 0 })
    let fired = 0
    setInterval(() => fired++, 1)
    if (async) await expect(t.clock.runAllAsync()).rejects.toThrow('10000 timers')
    else expect(() => t.clock.runAll()).toThrow('10000 timers')
    expect(fired).toBe(10_000)
    t.clock.uninstall()
  }
})

intent('real advancement stops on uninstall, supports defaults, and restores all exports', async (_, t) => {
  const original = { timeout: setTimeout, interval: timers.setInterval, immediate: timers.setImmediate, promise: promises.setTimeout, date: Date }
  for (const advanceWithRealTime of [true, 5]) {
    t.clock.install({ now: 100, advanceWithRealTime })
    await new Promise<void>((resolve) => setTimeout(resolve, 10))
    expect(t.clock.now()).toBeGreaterThanOrEqual(110)
    t.clock.uninstall()
  }
  t.clock.uninstall()
  expect(setTimeout).toBe(original.timeout)
  expect(timers.setInterval).toBe(original.interval)
  expect(timers.setImmediate).toBe(original.immediate)
  expect(promises.setTimeout).toBe(original.promise)
  expect(Date).toBe(original.date)
  await realSleep(25)
  expect(() => t.clock.tick(1)).toThrow('not installed')
})

intent('clock supports partial API installations and validates inputs', async (_, t) => {
  const date = Date
  t.clock.install({ now: 50, apis: ['setInterval'] })
  let count = 0
  const id = setInterval(() => count++, 2)
  await t.clock.tickAsync(5)
  clearInterval(id)
  expect(count).toBe(2)
  expect(Date).toBe(date)
  expect(t.clock.now()).toBe(55)
  const times: number[] = []
  const defaultInterval = setInterval(() => {
    times.push(t.clock.now())
    if (times.length === 3) clearInterval(defaultInterval)
  })
  await t.clock.runAllAsync()
  expect(times).toEqual([55, 56, 57])
  expect(() => t.clock.install()).toThrow('already installed')
  expect(() => new Clock(t.mock.timers).install()).toThrow('serial intents')
  expect(() => t.clock.tick(-1)).toThrow('duration')
  expect(() => t.clock.setTime(new Date(NaN))).toThrow('time')
  t.clock.uninstall()
  t.clock.install({ now: new Date(100), apis: ['Date'] })
  expect(Date.now()).toBe(100)
  t.clock.setTime(200)
  expect(Date.now()).toBe(200)
})

intent('uninstall cancels queued async advances before reinstalling', async (_, t) => {
  t.clock.install({ now: 100 })
  let fired = false
  setTimeout(() => { fired = true }, 5)
  const canceled = t.clock.tickAsync(10)
  t.clock.uninstall()
  t.clock.install({ now: 200 })
  setTimeout(() => { fired = true }, 0)
  await t.clock.tickAsync(0)
  await canceled
  expect(fired).toBe(true)
  expect(t.clock.now()).toBe(200)
  t.clock.uninstall()
  for (const advanceWithRealTime of [NaN, -1, 0]) {
    expect(() => t.clock.install({ advanceWithRealTime })).toThrow('advanceWithRealTime')
  }
})

intent('real intent, step and cleanup timeouts survive fake timers, and teardown restores clocks', async (_, t) => {
  const dir = tempProject(t)
  writeFileSync(join(dir, 'package.json'), '{"type":"module"}')
  writeFileSync(join(dir, 'clock.intent.ts'), `import { intent, expect } from 'intended'
import timers from 'node:timers'
import promises from 'node:timers/promises'
const original = { timeout: setTimeout, date: Date, promise: promises.setTimeout }
intent('intent timeout', { timeout: 40 }, (_, t) => {
  t.clock.install({ advanceWithRealTime: true })
  return new Promise(() => {})
})
intent('step timeout', { timeout: 200 })
  .given('clock', (_, t) => t.clock.install())
  .when('stuck', () => new Promise(() => {}), { timeout: 30 })
intent('cleanup timeout', { timeout: 30 }, (_, t) => {
  t.clock.install()
  t.cleanup(() => new Promise(() => {}))
})
intent('restored', () => {
  expect(setTimeout).toBe(original.timeout)
  expect(timers.setTimeout).toBe(original.timeout)
  expect(promises.setTimeout).toBe(original.promise)
  expect(Date).toBe(original.date)
})`)
  const run = await runEvents(dir, ['--workers', '1', '--isolation', 'serial'])
  expect(finalEnd(run.events, 'intent timeout').status).toBe('timeout')
  expect(finalEnd(run.events, 'step timeout').status).toBe('timeout')
  expect(finalEnd(run.events, 'cleanup timeout').status).toBe('failed')
  expect(finalEnd(run.events, 'restored').status).toBe('passed')
})
