import { execFileSync } from 'node:child_process'
import { symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { intent, expect } from 'intended'
import { transform } from '@intendedjs/codemod'
import { runEvents, tempProject } from '../../intended/test/helpers.ts'

const source = `import { test, expect, vi as poll, beforeEach } from 'vitest'
let ready = false
beforeEach(async () => {
  ready = false
  setTimeout(() => { ready = true }, 5)
  await poll.waitUntil(() => ready, { interval: 2, timeout: 300 })
})
test('waitFor returns falsy successes and retries errors', async () => {
  expect(await poll.waitFor(() => false)).toBe(false)
  let calls = 0
  const result = await poll.waitFor(async () => {
    if (++calls < 3) throw new Error('not ready')
    return 'ready'
  }, { interval: 2, timeout: 300 })
  expect(result).toBe('ready')
  expect(calls).toBe(3)
  expect(ready).toBe(true)
})
test('waitUntil retries falsy values and returns the successful value', async () => {
  let calls = 0
  expect(await poll.waitUntil(async () => ++calls >= 3 && 'value', { interval: 2, timeout: 300 })).toBe('value')
  const error = new Error('stop immediately')
  calls = 0
  await expect(poll.waitUntil(() => { calls++; throw error }, 300)).rejects.toBe(error)
  await new Promise(resolve => setTimeout(resolve, 8))
  expect(calls).toBe(1)
})
test('timeouts preserve the last error and a custom message', async () => {
  const error = new Error('last error')
  await expect(poll.waitFor(() => { throw error }, { interval: 2, timeout: 15, message: 'custom' })).rejects.toBe(error)
  expect(error.message).toBe('custom: last error')
  await expect(poll.waitUntil(() => false, { interval: 2, timeout: 15 })).rejects.toThrow('Timed out in waitUntil!')
  await expect(poll.waitFor(() => new Promise(() => {}), { interval: 2, timeout: 15 })).rejects.toThrow('Timed out in waitFor!')
})
test('pending async checks never overlap', async () => {
  let active = 0
  let max = 0
  let calls = 0
  await poll.waitUntil(async () => {
    active++
    max = Math.max(max, active)
    await new Promise(resolve => setTimeout(resolve, 5))
    active--
    return ++calls >= 2
  }, { interval: 1, timeout: 300 })
  expect(max).toBe(1)
})`

for (const pool of ['threads', 'processes'] as const) {
  intent(`polling conversions preserve Vitest success, retry and failure behavior (${pool})`, async (_, t) => {
    const dir = tempProject(t)
    writeFileSync(join(dir, 'package.json'), '{"type":"module"}')
    const { code, notes } = transform(source, 'waits.test.ts')
    expect(notes).toEqual([])
    expect(code).toContain('t.waitFor(')
    writeFileSync(join(dir, 'waits.intent.ts'), code)
    expect((await runEvents(dir, ['--pool', pool])).events.at(-1)).toMatchObject({ passed: 4, failed: 0 })
    if (pool === 'threads') {
      const vitest = fileURLToPath(new URL('../../../node_modules/vitest', import.meta.url))
      symlinkSync(vitest, join(dir, 'node_modules/vitest'), process.platform === 'win32' ? 'junction' : 'dir')
      writeFileSync(join(dir, 'waits.test.ts'), source)
      expect(execFileSync(process.execPath, [join(vitest, 'vitest.mjs'), 'run', '--maxWorkers', '1'], { cwd: dir, encoding: 'utf8' })).toContain('4 passed')
    }
  })
}

for (const pool of ['threads', 'processes'] as const) {
  intent(`polling stops on the intent abort signal (${pool})`, async (_, t) => {
    const dir = tempProject(t)
    writeFileSync(join(dir, 'package.json'), '{"type":"module"}')
    const { code, notes } = transform(`import { test, expect, vi } from 'vitest'
let calls = 0
test('aborted poll', async () => {
  await vi.waitFor(() => { calls++; throw new Error('retry') }, { timeout: 5000, interval: 2 })
}, 80)
test('no leaked polls', async () => {
  const before = calls
  await new Promise(resolve => setTimeout(resolve, 20))
  expect(calls).toBe(before)
  expect(calls).toBeGreaterThan(0)
})`, 'abort.test.ts')
    expect(notes).toEqual([])
    writeFileSync(join(dir, 'abort.intent.ts'), code)
    const result = await runEvents(dir, ['--pool', pool, '--workers', '1'])
    expect(result.events.at(-1)).toMatchObject({ passed: 1, failed: 1 })
    expect(result.events.filter(e => e.type === 'run:error')).toEqual([])
    expect(result.events.filter(e => e.type === 'intent:end' && e.status === 'timeout')).toHaveLength(1)
  })
}

intent('polling conversion supports JavaScript and CommonJS without helper-name collisions', async (_, t) => {
  for (const extension of ['js', 'cjs']) {
    const dir = tempProject(t)
    writeFileSync(join(dir, 'package.json'), '{"type":"module"}')
    writeFileSync(join(dir, 'intended.config.ts'), `export default { include: ['**/*.intent.${extension}'] }`)
    const input = `${extension === 'cjs' ? "const { test, expect, vi: api } = require('vitest')" : "import { test, expect, vi as api } from 'vitest'"}
const pollUntilSettled = 42
test('polls', async () => {
  let calls = 0
  expect(await api.waitUntil(() => ++calls > 1 && 'ready', { interval: 1, timeout: 200 })).toBe('ready')
  expect(await api.waitFor(() => pollUntilSettled, 200)).toBe(42)
})`
    const { code, notes } = transform(input, `waits.test.${extension}`)
    expect(notes).toEqual([])
    writeFileSync(join(dir, `waits.intent.${extension}`), code)
    expect((await runEvents(dir)).events.at(-1)).toMatchObject({ passed: 1, failed: 0 })
  }
})

intent('fake-timer polling, worker lifetimes and invalid signatures remain TODOs', () => {
  for (const input of [
    "vi.waitFor(() => true); test('x', () => {})",
    "beforeAll(async () => { await vi.waitUntil(() => true) }); test('x', () => {})",
    "test('x', async () => { vi.useFakeTimers(); await vi.waitFor(() => true) })",
    "beforeEach(() => vi.useFakeTimers()); test('x', async () => { await vi.waitUntil(() => true) })",
    "test('x', async () => { await vi.waitFor(); await vi.waitUntil(...args) })",
    "test('x', async () => { await jest.waitFor(() => true) })",
  ]) {
    const { code, notes } = transform(`import { test, vi, beforeAll, beforeEach } from 'vitest'\n${input}`, 'manual.test.ts')
    expect(notes.length).toBeGreaterThan(0)
    expect(code).not.toContain('const pollUntilSettled')
  }
})
