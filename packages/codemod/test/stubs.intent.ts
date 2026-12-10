import { execFileSync } from 'node:child_process'
import { symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { intent, expect } from 'intended'
import { transform } from '@intendedjs/codemod'
import { runEvents, tempProject } from '../../intended/test/helpers.ts'

const source = `import { test, expect, vi as api, beforeEach, afterEach } from 'vitest'
const key = Symbol.for('stub fixture')
Object.defineProperty(globalThis, key, { get: () => 'original', configurable: true, enumerable: false })
const original = Object.getOwnPropertyDescriptor(globalThis, key)
process.env.STUB_EXISTING = 'original'
beforeEach(() => {
  api.stubGlobal(key, 'hook')
  api.stubEnv('STUB_EXISTING', 'hook')
})
afterEach(() => {
  api.unstubAllGlobals()
  api.unstubAllEnvs()
  expect(Object.getOwnPropertyDescriptor(globalThis, key)).toEqual(original)
  expect(process.env.STUB_EXISTING).toBe('original')
  expect(Object.hasOwn(globalThis, '__stubMissing')).toBe(false)
  expect(Object.hasOwn(process.env, 'STUB_MISSING')).toBe(false)
})
test('repeated stubs restore the first value', () => {
  expect(globalThis[key]).toBe('hook')
  api.stubGlobal(key, 'test')
  api.stubGlobal('__stubMissing', undefined)
  api.stubEnv('STUB_EXISTING', undefined)
  api.stubEnv('STUB_MISSING', 'created')
  expect(Object.hasOwn(process.env, 'STUB_EXISTING')).toBe(false)
  expect(process.env.STUB_MISSING).toBe('created')
  expect(Object.hasOwn(globalThis, '__stubMissing')).toBe(true)
  api.unstubAllGlobals()
  api.unstubAllEnvs()
  expect(globalThis[key]).toBe('original')
  expect(process.env.STUB_EXISTING).toBe('original')
  api.stubGlobal(key, 'second cycle')
  api.stubEnv('STUB_EXISTING', 'second cycle')
})
test('hooks share the intent stub state', () => {
  expect(globalThis[key]).toBe('hook')
  expect(process.env.STUB_EXISTING).toBe('hook')
})
`

for (const pool of ['threads', 'processes'] as const) {
  intent(`global and environment stubs preserve Vitest restoration semantics (${pool})`, async (_, t) => {
    const dir = tempProject(t)
    writeFileSync(join(dir, 'package.json'), '{"type":"module"}')
    const result = transform(source, 'stubs.test.ts')
    // One note per file says when the stubs end, which differs from Vitest without unstubEnvs / unstubGlobals.
    expect(result.notes.map((n) => [n.info, n.message.split(':')[0]])).toEqual([[true, 'stubGlobal']])
    expect(result.code).toContain('t.stubGlobal(')
    writeFileSync(join(dir, 'stubs.intent.ts'), result.code)
    expect((await runEvents(dir, ['--pool', pool])).events.at(-1)).toMatchObject({ passed: 2, failed: 0 })
    if (pool === 'threads') {
      const vitest = fileURLToPath(new URL('../../../node_modules/vitest', import.meta.url))
      symlinkSync(vitest, join(dir, 'node_modules/vitest'), process.platform === 'win32' ? 'junction' : 'dir')
      writeFileSync(join(dir, 'stubs.test.ts'), source)
      const output = execFileSync(process.execPath, [join(vitest, 'vitest.mjs'), 'run', '--maxWorkers', '1'], { cwd: dir, encoding: 'utf8' })
      expect(output).toContain('2 passed')
    }
  })
}

for (const pool of ['threads', 'processes'] as const) {
  intent(`stub cleanup runs after hooks and after failures (${pool})`, async (_, t) => {
    const dir = tempProject(t)
    writeFileSync(join(dir, 'package.json'), '{"type":"module"}')
    const source = `import { test, expect, vi, afterEach } from 'vitest'
let attempt = 0
afterEach(() => {
  if (attempt === 1) {
    expect(globalThis.__stubFailure).toBe('stubbed')
    expect(process.env.STUB_FAILURE).toBe('stubbed')
  }
})
test('fails after stubbing', () => {
  attempt++
  vi.stubGlobal('__stubFailure', 'stubbed')
  vi.stubEnv('STUB_FAILURE', 'stubbed')
  throw new Error('intentional failure')
})
test('next intent sees restored globals', () => {
  attempt++
  expect(Object.hasOwn(globalThis, '__stubFailure')).toBe(false)
  expect(Object.hasOwn(process.env, 'STUB_FAILURE')).toBe(false)
})`
    const { code, notes } = transform(source, 'failure.test.ts')
    expect(notes.filter((n) => !n.info)).toEqual([])
    writeFileSync(join(dir, 'failure.intent.ts'), code)
    const run = await runEvents(dir, ['--pool', pool, '--workers', '1'])
    expect(run.events.at(-1)).toMatchObject({ passed: 1, failed: 1 })
    expect(run.events.filter(e => e.type === 'run:error')).toEqual([])
    const failures = JSON.stringify(run.events.filter(e => e.type === 'intent:end' && e.status === 'failed'))
    expect(failures).toContain('intentional failure')
    expect(failures).not.toContain('expected value')
  })
}

intent('stub conversion supports JavaScript, CommonJS, dynamic arguments and boolean env flags', async (_, t) => {
  for (const extension of ['js', 'cjs']) {
    const dir = tempProject(t)
    writeFileSync(join(dir, 'package.json'), '{"type":"module"}')
    writeFileSync(join(dir, 'intended.config.ts'), `export default { include: ['**/*.intent.${extension}'] }`)
    const source = `${extension === 'cjs' ? "const { test, expect, vi: api } = require('vitest')" : "import { test, expect, vi as api } from 'vitest'"}
const intentStubs = 'existing name'
test('dynamic values', () => {
  let calls = 0
  const key = () => { calls++; return '__stubDynamic' }
  api.stubGlobal(key(), 42)
  expect(calls).toBe(1)
  expect(globalThis.__stubDynamic).toBe(42)
  api.stubEnv('PROD', false)
  expect(process.env.PROD).toBe('')
  api.stubEnv('PROD', true)
  expect(process.env.PROD).toBe('1')
  api.stubGlobal('Object', {})
  api.stubGlobal('String', {})
  api.stubEnv('STUB_BUILTINS', 'ok')
  api.unstubAllEnvs()
  api.unstubAllGlobals()
  expect(Object.hasOwn(process.env, 'STUB_BUILTINS')).toBe(false)
  expect(Object.hasOwn(globalThis, '__stubDynamic')).toBe(false)
  expect(intentStubs).toBe('existing name')
})
test('expression body', () => api.stubGlobal('__stubExpression', 1))
test('expression cleanup', () => { expect(Object.hasOwn(globalThis, '__stubExpression')).toBe(false) })`
    const { code, notes } = transform(source, `stubs.test.${extension}`)
    expect(notes.filter((n) => !n.info)).toEqual([])
    writeFileSync(join(dir, `stubs.intent.${extension}`), code)
    expect((await runEvents(dir, [`stubs.intent.${extension}`])).events.at(-1)).toMatchObject({ passed: 3, failed: 0 })
  }
})

intent('unsafe stub lifetimes, chaining and bundler envs stay TODOs', async (_, t) => {
  for (const source of [
    "vi.stubGlobal('x', 1); test('x', () => {})",
    "beforeAll(() => vi.stubEnv('X', '1')); test('x', () => {})",
    "test('x', () => { const api = vi.stubGlobal('x', 1) })",
    "test('x', () => vi.stubEnv('X', '1').unstubAllEnvs())",
    "test.concurrent('x', () => { vi.stubGlobal('x', 1) })",
    "beforeEach(() => { vi.stubGlobal('x', 1) }); test.concurrent('x', () => {})",
    "test('x', () => { vi.stubEnv('MODE', 'test'); console.log(import.meta.env.MODE) })",
    "test('x', () => { vi.stubGlobal(...args); vi.unstubAllGlobals('x') })",
  ]) {
    const result = transform(`import { test, vi, beforeEach, beforeAll } from 'vitest'\n${source}`, 'unsafe.test.ts')
    expect(result.notes.length).toBeGreaterThan(0)
    expect(result.code).not.toContain('new WeakMap')
  }
  const dir = tempProject(t)
  writeFileSync(join(dir, 'package.json'), '{"type":"module"}')
  const chain = transform("import { test, vi } from 'vitest'\ntest('chain', () => vi.stubGlobal('__stubChain', 1).unstubAllGlobals())", 'chain.test.ts')
  expect(chain.notes).toHaveLength(1)
  writeFileSync(join(dir, 'chain.intent.ts'), chain.code)
  expect((await runEvents(dir)).events.at(-1)).toMatchObject({ passed: 1, failed: 0 })
})
