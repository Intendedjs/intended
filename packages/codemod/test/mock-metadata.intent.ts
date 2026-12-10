import { execFileSync } from 'node:child_process'
import { symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { intent, expect } from 'intended'
import { transform } from '@intendedjs/codemod'
import { runEvents, tempProject } from '../../intended/test/helpers.ts'

const suite = (kind: 'vi' | 'jest') => `${kind === 'vi' ? "import { test, expect, vi as api } from 'vitest'" : 'const api = jest'}
test('results distinguish incomplete calls and throwing undefined', async () => {
  const fn = api.fn(function (depth) {
    expect(fn.mock.results[0].type).toBe('incomplete')
    if (depth) return fn(depth - 1)
    throw undefined
  })
  try { fn(1) } catch (error) { expect(error).toBe(undefined) }
  expect(fn.mock.results).toEqual([{ type: 'throw', value: undefined }, { type: 'throw', value: undefined }])
  const asyncFn = api.fn(async () => 42)
  const promise = asyncFn()
  expect(asyncFn.mock.results).toEqual([{ type: 'return', value: promise }])
  await promise
  expect(asyncFn.mock.results[0].type).toBe('return')
  const previous = fn.mock.results
  fn.mockClear()
  expect(fn.mock.results).toEqual([])
  expect(previous).toHaveLength(2)
})
test('instances and contexts preserve calls and constructor return overrides', () => {
  const returned = { replacement: true }
  const fn = api.fn(function () { return returned })
  const receiver = { fn }
  receiver.fn()
  const constructed = new fn()
  expect(constructed).toBe(returned)
  expect(fn.mock.contexts[0]).toBe(receiver)
  expect(fn.mock.instances[0]).toBe(receiver)
  ${kind === 'jest' ? "const Arrow = api.fn(() => returned); expect(new Arrow()).toBe(returned)" : ''}
  ${kind === 'vi' ? "expect(fn.mock.instances[1]).toBe(returned); expect(fn.mock.contexts[1]).toBe(returned)" : "expect(fn.mock.instances[1]).toBeInstanceOf(fn); expect(fn.mock.instances[1]).not.toBe(returned); expect(fn.mock.contexts[1]).toBe(fn.mock.instances[1])"}
  fn.mockReset()
  expect(fn.mock.instances).toEqual([])
  expect(fn.mock.contexts).toEqual([])
})
test('once implementations form one queue across aliases, loops and async results', async () => {
  const fn = api.fn(() => 'default')
  const alias = fn
  for (const value of ['first', 'second']) alias.mockReturnValueOnce(value)
  fn.mockImplementationOnce(() => 'third')
  fn.mockResolvedValueOnce('fourth')
  fn.mockRejectedValueOnce('fifth')
  expect(fn()).toBe('first')
  expect(alias()).toBe('second')
  expect(fn()).toBe('third')
  expect(await fn()).toBe('fourth')
  await expect(fn()).rejects.toBe('fifth')
  expect(fn()).toBe('default')
  fn.mockReturnValueOnce('pending')
  fn.mockClear()
  expect(fn()).toBe('pending')
  fn.mockReturnValueOnce('discarded')
  fn.mockReset()
  expect(fn()).toBe(${kind === 'vi' ? "'default'" : 'undefined'})
})`

for (const kind of ['vi', 'jest'] as const) {
  for (const pool of ['threads', 'processes']) {
    intent(`${kind} metadata and once queues match the original runner (${pool})`, async (_, t) => {
      const dir = tempProject(t)
      writeFileSync(join(dir, 'package.json'), '{"type":"module"}')
      const source = kind === 'jest' ? suite(kind).replace('const api = jest', '').replaceAll(/\bapi\b/g, 'jest') : suite(kind)
      if (pool === 'threads') {
        if (kind === 'vi') {
          const vitest = fileURLToPath(new URL('../../../node_modules/vitest', import.meta.url))
          symlinkSync(vitest, join(dir, 'node_modules/vitest'), process.platform === 'win32' ? 'junction' : 'dir')
          writeFileSync(join(dir, 'original.test.js'), source)
          expect(execFileSync(process.execPath, [join(vitest, 'vitest.mjs'), 'run', '--maxWorkers', '1'], { cwd: dir, encoding: 'utf8' })).toContain('3 passed')
        } else {
          const jest = fileURLToPath(new URL('../../../node_modules/jest/bin/jest.js', import.meta.url))
          writeFileSync(join(dir, 'original.test.cjs'), source)
          const result = execFileSync(process.execPath, [jest, '--runInBand', '--config', '{"testRegex":"original.test.cjs$"}', '--json'], { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
          expect(JSON.parse(result).numPassedTests).toBe(3)
        }
      }
      const { code, notes } = transform(source, 'metadata.test.js')
      expect(notes).toEqual([])
      writeFileSync(join(dir, 'metadata.intent.js'), code)
      const result = await runEvents(dir, ['--pool', pool])
      expect(result.events.filter(e => e.type === 'run:error')).toEqual([])
      expect(result.events.at(-1)).toMatchObject({ passed: 3, failed: 0 })
    })
  }
}

for (const kind of ['vi', 'jest']) {
  intent(`${kind} automock metadata retains constructor semantics`, async (_, t) => {
    const dir = tempProject(t)
    writeFileSync(join(dir, 'package.json'), '{"type":"module"}')
    writeFileSync(join(dir, 'dependency.js'), 'export function Item() {}\nexport function read() {}\n')
    const source = `${kind === 'vi' ? "import { test, expect, vi } from 'vitest'" : ''}
import { Item, read } from './dependency.js'
${kind}.mock('./dependency.js')
test('automock metadata', () => {
  const value = new Item()
  expect(Item.mock.instances).toHaveLength(1)
  expect(Item.mock.instances[0]).toBe(value)
  expect(Item.mock.results[0]).toEqual({ type: 'return', value: ${kind === 'vi' ? 'value' : 'undefined'} })
  const receiver = { read }
  receiver.read()
  expect(read.mock.contexts[0]).toBe(receiver)
  ${kind}.clearAllMocks()
  expect(Item.mock.results).toEqual([])
  expect(read.mock.contexts).toEqual([])
})`
    const { code, notes } = transform(source, 'auto.test.ts')
    expect(notes).toEqual([])
    writeFileSync(join(dir, 'auto.intent.ts'), code)
    for (const pool of ['threads', 'processes']) {
      const result = await runEvents(dir, ['--pool', pool])
      expect(result.events.filter(e => e.type === 'run:error')).toEqual([])
      expect(result.events.at(-1)).toMatchObject({ passed: 1, failed: 0 })
    }
  })
}

intent('metadata and captured once values work in TypeScript and CommonJS', async (_, t) => {
  for (const extension of ['ts', 'cjs']) {
    const dir = tempProject(t)
    writeFileSync(join(dir, 'package.json'), '{"type":"module"}')
    writeFileSync(join(dir, 'intended.config.ts'), `export default { include: ['**/*.intent.${extension}'] }`)
    const source = `${extension === 'cjs' ? "const { test, expect, vi: api } = require('vitest')" : "import { test, expect, vi as api } from 'vitest'"}
test('metadata and capture', async () => {
  const fn = api.fn()
  let value = 'before'
  fn.mockResolvedValueOnce(value)
  value = 'after'
  expect(await fn()).toBe('before')
  expect(fn.mock.contexts[0]).toBe(undefined)
  const previous = fn.mock.contexts
  api.clearAllMocks()
  expect(fn.mock.contexts).toEqual([])
  expect(previous).toHaveLength(1)
  const failing = api.fn(function () { throw undefined })
  try { new failing() } catch {}
  expect(failing.mock.results).toEqual([{ type: 'throw', value: undefined }])
  expect(failing.mock.instances[0]).toBe(undefined)
})`
    const { code, notes } = transform(source, `metadata.test.${extension}`)
    expect(notes).toEqual([])
    writeFileSync(join(dir, `metadata.intent.${extension}`), code)
    expect((await runEvents(dir)).events.at(-1)).toMatchObject({ passed: 1, failed: 0 })
  }
})

intent('unknown, extracted and replaced mock metadata remains a reviewable TODO', async (_, t) => {
  for (const expression of ['const saved = fn.mock', 'fn.mock.results = []', 'delete fn.mock.instances']) {
    const { code, notes } = transform(`import { test, vi } from 'vitest'\ntest('manual', () => { const fn = vi.fn(); ${expression} })`, 'manual.test.ts')
    expect(notes).toHaveLength(1)
    const dir = tempProject(t)
    writeFileSync(join(dir, 'package.json'), '{"type":"module"}')
    writeFileSync(join(dir, 'manual.intent.ts'), code)
    expect((await runEvents(dir)).events.at(-1)).toMatchObject({ passed: 1, failed: 0 })
  }
  const { notes } = transform("import { fn } from './external'\ntest('unknown', () => { console.log(fn.mock.results) })")
  expect(notes).toHaveLength(1)
  expect(notes[0]?.message).toContain('unknown spy origin')
})
