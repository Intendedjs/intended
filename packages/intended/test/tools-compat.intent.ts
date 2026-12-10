import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { intent, expect } from 'intended'
import { createMockRegistry, eachTitle } from 'intended/compat'
import { runEvents, tempProject } from './helpers.ts'

intent('t.waitFor retries throws, t.waitUntil retries falsy values, and both keep real time under t.clock', async (_, t) => {
  let calls = 0
  expect(await t.waitFor(() => { if (++calls < 3) throw new Error('not yet'); return 'ready' }, { interval: 1 })).toBe('ready')
  t.clock.install()
  let polls = 0
  expect(await t.waitUntil(() => ++polls >= 2 && polls, { interval: 1 })).toBe(2)
  const error = new Error('last')
  await expect(t.waitFor(() => { throw error }, { interval: 1, timeout: 10, message: 'custom' })).rejects.toBe(error)
  expect(error.message).toBe('custom: last')
  await expect(t.waitUntil(() => false, { interval: 1, timeout: 10 })).rejects.toThrow('Timed out in waitUntil!')
})

intent('stubs last until the intent ends, after its cleanups, and unstub restores early', async (_, t) => {
  const dir = tempProject(t)
  writeFileSync(join(dir, 'package.json'), '{"type":"module"}')
  writeFileSync(join(dir, 'stubs.intent.ts'), `import { intent, expect } from 'intended'
process.env.KEPT = 'original'
intent('stubs', { serial: true }, (_, t) => {
  t.stubGlobal('__stubbed', 1)
  t.stubEnv('KEPT', 'changed')
  t.stubEnv('ADDED', 'x')
  t.cleanup(() => { if (process.env.KEPT !== 'changed' || globalThis.__stubbed !== 1) throw new Error('restored too early') })
  t.stubEnv('EARLY', 'y')
  t.unstubAllEnvs()
  expect(process.env.EARLY).toBe(undefined)
  expect(process.env.KEPT).toBe('original')
  t.stubEnv('KEPT', 'changed')
})
intent('after', { serial: true }, () => {
  expect(Object.hasOwn(globalThis, '__stubbed')).toBe(false)
  expect(process.env.KEPT).toBe('original')
  expect(Object.hasOwn(process.env, 'ADDED')).toBe(false)
})
`)
  const run = await runEvents(dir, ['--workers', '1'])
  expect(run.events.at(-1)).toMatchObject({ passed: 2, failed: 0 })
})

intent('the compat registry gives Vitest and Jest their own mockReset and records results', (_, t) => {
  const registry = createMockRegistry()
  registry.begin(t)
  const cleanup = (fn: () => void) => registry.onCleanup(t, fn)
  const vi = registry.fn(t.mock, 'vi', cleanup, () => 1)
  const jest = registry.fn(t.mock, 'jest', cleanup, () => 1)
  vi.mock.mockImplementation(() => 2)
  jest.mock.mockImplementation(() => 2)
  expect([vi(), jest()]).toEqual([2, 2])
  expect(registry.metadata(vi, 'results')).toEqual([{ type: 'return', value: 2 }])
  registry.all('vi', 'reset')
  registry.reset(jest, false)
  expect([vi(), jest()]).toEqual([1, undefined])
  const target = { greet: () => 'hi' }
  const spy = registry.method(t.mock, 'vi', cleanup, target, 'greet', () => 'mocked')
  expect(target.greet()).toBe('mocked')
  registry.reset(spy, true)
  expect(target.greet()).toBe('hi')
})

intent('eachTitle formats .each titles as Vitest does, numbering only titles without the index', () => {
  expect(eachTitle('%s and %d %%, row %#/%$', ['a', 2], 4)).toBe('a and 2 %, row 4/5')
  expect(eachTitle('$user.name is $missing', [{ user: { name: 'Ada' } }])).toBe('Ada is $missing')
  expect(eachTitle('%s', [{}], 1, { number: true })).toBe('{} [1]')
  expect(eachTitle('$a %s $#', [{ a: 1 }], 2, { tagged: true, number: true })).toBe('1 %s 2')
})
