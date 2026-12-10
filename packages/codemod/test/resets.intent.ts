import { execFileSync } from 'node:child_process'
import { symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { intent, expect } from 'intended'
import { transform } from '@intendedjs/codemod'
import { runEvents, tempProject } from '../../intended/test/helpers.ts'

const suite = (kind: 'vi' | 'jest') => `${kind === 'vi' ? "import { test, expect, vi } from 'vitest'" : ''}
const shared = ${kind}.fn(() => 'shared')
test('function reset clears history and pending once implementations', () => {
  const fn = ${kind}.fn(() => 'initial')
  const alias = fn
  fn('first')
  fn.mockReturnValueOnce('pending')
  alias.mockReset()
  expect(fn).toHaveBeenCalledTimes(0)
  expect(fn()).toBe(${kind === 'vi' ? "'initial'" : 'undefined'})
  fn.mockReturnValue('changed')
  fn.mockRestore()
  expect(fn).toHaveBeenCalledTimes(0)
  expect(fn()).toBe(${kind === 'vi' ? "'initial'" : 'undefined'})
  const chained = ${kind}.fn().mockReturnValue('configured')
  chained.mockReset()
  expect(chained()).toBe(undefined)
  const Constructor = ${kind}.fn()
  new Constructor()
  Constructor.mockReset()
  expect(new Constructor()).toBeInstanceOf(Constructor)
})
test('method reset keeps the installed spy; restore detaches it', () => {
  const original = () => 'real'
  const object = { read: original }
  const spy = ${kind}.spyOn(object, 'read')
  spy.mockReturnValue('changed')
  object.read()
  spy.mockReturnValueOnce('pending')
  spy.mockReset()
  expect(object.read).toBe(spy)
  expect(spy).toHaveBeenCalledTimes(0)
  expect(object.read()).toBe(${kind === 'vi' ? "'real'" : 'undefined'})
  spy.mockRestore()
  expect(spy).toHaveBeenCalledTimes(0)
  expect(object.read).toBe(original)
  expect(object.read()).toBe('real')
  expect(spy()).toBe(${kind === 'vi' ? "'real'" : 'undefined'})
})
test('resetAll covers unnamed functions, methods and shared functions', () => {
  const holder = { fn: ${kind}.fn(() => 'initial') }
  const object = { read: () => 'original' }
  const spy = ${kind}.spyOn(object, 'read').mockReturnValue('changed')
  holder.fn()
  object.read()
  shared.mockReturnValue('changed shared')
  shared()
  ${kind}.resetAllMocks()
  expect(holder.fn).toHaveBeenCalledTimes(0)
  expect(shared).toHaveBeenCalledTimes(0)
  expect(object.read).toBe(spy)
  expect(holder.fn()).toBe(${kind === 'vi' ? "'initial'" : 'undefined'})
  expect(shared()).toBe(${kind === 'vi' ? "'shared'" : 'undefined'})
  expect(object.read()).toBe(${kind === 'vi' ? "'original'" : 'undefined'})
})
test('restore removes inherited symbol methods from the instance', () => {
  const key = Symbol('method')
  const prototype = { [key]: () => 'inherited' }
  const object = Object.create(prototype)
  const spy = ${kind}.spyOn(object, key)
  spy.mockReturnValue('changed')
  spy.mockReset()
  expect(object[key]).toBe(spy)
  spy.mockRestore()
  expect(Object.hasOwn(object, key)).toBe(false)
  expect(object[key]()).toBe('inherited')
})
test('restoreAll restores methods but keeps detached history and implementations', () => {
  const object = { read: () => 'original' }
  const spy = ${kind}.spyOn(object, 'read')
  const fn = ${kind}.fn(() => 'initial')
  spy.mockReturnValue('changed')
  fn.mockReturnValue('changed function')
  spy()
  fn()
  ${kind}.restoreAllMocks()
  expect(object.read()).toBe('original')
  expect(spy).toHaveBeenCalledTimes(1)
  expect(fn).toHaveBeenCalledTimes(1)
  expect(spy()).toBe('changed')
  expect(fn()).toBe('changed function')
})`

for (const kind of ['vi', 'jest'] as const) {
  for (const pool of ['threads', 'processes'] as const) {
    intent(`${kind} mock resets preserve history, implementations and descriptors (${pool})`, async (_, t) => {
      const dir = tempProject(t)
      writeFileSync(join(dir, 'package.json'), '{"type":"module"}')
      const source = suite(kind)
      if (pool === 'threads') {
        if (kind === 'vi') {
          const vitest = fileURLToPath(new URL('../../../node_modules/vitest', import.meta.url))
          symlinkSync(vitest, join(dir, 'node_modules/vitest'), process.platform === 'win32' ? 'junction' : 'dir')
          writeFileSync(join(dir, 'original.test.js'), source)
          expect(execFileSync(process.execPath, [join(vitest, 'vitest.mjs'), 'run', '--maxWorkers', '1'], { cwd: dir, encoding: 'utf8' })).toContain('5 passed')
        } else {
          const jest = fileURLToPath(new URL('../../../node_modules/jest/bin/jest.js', import.meta.url))
          writeFileSync(join(dir, 'original.test.cjs'), source)
          const output = execFileSync(process.execPath, [jest, '--runInBand', '--config', '{"testRegex":"original.test.cjs$"}', '--json'], { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
          expect(JSON.parse(output).numPassedTests).toBe(5)
        }
      }
      const { code, notes } = transform(source, 'resets.test.js')
      expect(notes).toEqual([])
      writeFileSync(join(dir, 'resets.intent.js'), code)
      const result = await runEvents(dir, ['--pool', pool])
      expect(result.events.filter(e => e.type === 'run:error')).toEqual([])
      expect(result.events.at(-1)).toMatchObject({ passed: 5, failed: 0 })
    })
  }
}

for (const kind of ['vi', 'jest'] as const) {
  intent(`${kind} resets cover automocked exports and shared mocks between intents`, async (_, t) => {
    const dir = tempProject(t)
    writeFileSync(join(dir, 'package.json'), '{"type":"module"}')
    writeFileSync(join(dir, 'dependency.js'), "export const fn = () => 'real'\nexport const nested = { fn: () => 'nested real' }\n")
    const source = `${kind === 'vi' ? "import { test, expect, vi } from 'vitest'" : ''}
import { fn, nested } from './dependency.js'
${kind}.mock('./dependency.js')
const shared = ${kind}.fn(() => 'initial')
test('resets automocks', () => {
  fn.mockReturnValue('mocked')
  nested.fn.mockReturnValue('nested mocked')
  fn()
  nested.fn()
  ${kind}.resetAllMocks()
  expect(fn).toHaveBeenCalledTimes(0)
  expect(nested.fn).toHaveBeenCalledTimes(0)
  expect(fn()).toBe(undefined)
  expect(nested.fn()).toBe(undefined)
  fn.mockReturnValue('again')
  fn.mockRestore()
  expect(fn).toHaveBeenCalledTimes(0)
  expect(fn()).toBe(undefined)
  shared.mockReturnValue('changed')
})
test('shared mock cleanup preserves dispatcher behavior', () => {
  expect(shared()).toBe('initial')
  shared.mockReturnValue('second change')
  expect(shared()).toBe('second change')
  shared.mockReset()
  expect(shared()).toBe(${kind === 'vi' ? "'initial'" : 'undefined'})
})`
    const { code, notes } = transform(source, 'auto.test.js')
    expect(notes).toEqual([])
    writeFileSync(join(dir, 'auto.intent.js'), code)
    for (const pool of ['threads', 'processes']) {
      const result = await runEvents(dir, ['--pool', pool])
      expect(result.events.filter(e => e.type === 'run:error')).toEqual([])
      expect(result.events.at(-1)).toMatchObject({ passed: 2, failed: 0 })
    }
  })
}

intent('reset helpers run in TypeScript and CommonJS and avoid name collisions', async (_, t) => {
  for (const extension of ['ts', 'cjs']) {
    const dir = tempProject(t)
    writeFileSync(join(dir, 'package.json'), '{"type":"module"}')
    writeFileSync(join(dir, 'intended.config.ts'), `export default { include: ['**/*.intent.${extension}'] }`)
    const source = `${extension === 'cjs' ? "const { test, expect, vi: api, beforeEach } = require('vitest')" : "import { test, expect, vi as api, beforeEach } from 'vitest'"}
const mockResets = 'existing'
beforeEach(() => api.resetAllMocks())
test('reset', () => {
  const fn = api.fn(() => 1)
  fn.mockReturnValue(2)
  fn.mockReset()
  expect(fn()).toBe(1)
  expect(mockResets).toBe('existing')
})`
    const { code, notes } = transform(source, `typed.test.${extension}`)
    expect(notes).toEqual([])
    writeFileSync(join(dir, `typed.intent.${extension}`), code)
    expect((await runEvents(dir)).events.at(-1)).toMatchObject({ passed: 1, failed: 0 })
  }
})

for (const pool of ['threads', 'processes']) {
  intent(`reset-aware spies restore properties and shared implementations after failure (${pool})`, async (_, t) => {
    const dir = tempProject(t)
    writeFileSync(join(dir, 'package.json'), '{"type":"module"}')
    const { code, notes } = transform(`import { test, expect, vi, afterEach } from 'vitest'
const shared = vi.fn(() => 'initial')
const prototype = { read: () => 'original' }
const object = Object.create(prototype)
let installed
let checked = false
afterEach(() => {
  if (installed) {
    expect(object.read).toBe(installed)
    expect(object.read()).toBe('changed')
    checked = true
    installed = undefined
  }
})
test('fails', () => {
  shared.mockReset()
  shared.mockReturnValue('changed')
  installed = vi.spyOn(object, 'read').mockReturnValue('changed')
  throw new Error('expected failure')
})
test('restored', () => {
  expect(checked).toBe(true)
  expect(shared()).toBe('initial')
  expect(Object.hasOwn(object, 'read')).toBe(false)
  expect(object.read()).toBe('original')
})`, 'failed.test.ts')
    expect(notes).toEqual([])
    writeFileSync(join(dir, 'failed.intent.ts'), code)
    expect((await runEvents(dir, ['--pool', pool, '--workers', '1'])).events.at(-1)).toMatchObject({ passed: 1, failed: 1 })
  })
}
