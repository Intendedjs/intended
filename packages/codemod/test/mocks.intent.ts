import { execFileSync } from 'node:child_process'
import { readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { intent, expect } from 'intended'
import { transform } from '@intendedjs/codemod'
import { runEvents, tempProject } from '../../intended/test/helpers.ts'

/** Each note's line in the converted file, with the code there. */
const located = (r: { code: string; notes: { line: number }[] }) => r.notes.map((n) => [n.line, r.code.split('\n')[n.line - 1]!.trim()])

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}.test.ts`, import.meta.url), 'utf8')

intent('timer scenarios pass unchanged in Vitest and after conversion to t.clock', async (_, t) => {
  const dir = tempProject(t)
  writeFileSync(join(dir, 'package.json'), '{"type":"module"}')
  const vitest = fileURLToPath(new URL('../../../node_modules/vitest', import.meta.url))
  symlinkSync(vitest, join(dir, 'node_modules/vitest'), process.platform === 'win32' ? 'junction' : 'dir')
  const source = fixture('timers')
  writeFileSync(join(dir, 'timers.test.ts'), source)
  const out = execFileSync(process.execPath, [join(vitest, 'vitest.mjs'), 'run', '--maxWorkers', '1'], { cwd: dir, encoding: 'utf8', env: { ...process.env, NO_COLOR: '1', FORCE_COLOR: '0' } })
  expect(out).toContain('8 passed')
  for (const framework of ['vi', 'jest']) {
    const result = transform(framework === 'vi' ? source : source.replaceAll('vitest', '@jest/globals').replaceAll(/\bvi\b/g, 'jest'))
    expect(result.notes).toEqual([])
    expect(result.code).toContain('t.clock.nextAsync()')
    expect(result.code).toContain('await t.clock.tickAsync(10)')
    writeFileSync(join(dir, 'timers.intent.ts'), result.code)
    const run = await runEvents(dir)
    expect(run.events.at(-1)).toMatchObject({ type: 'run:end', passed: 8, failed: 0 })
    expect(run.code).toBe(0)
  }
})

intent('timer options, expression bodies, aliases and result queries convert consistently', async (_, t) => {
  const source = `import { vi as time, it, expect } from 'vitest'
it('options', async () => {
  const now = 100
  time.useFakeTimers({ now, toFake: ['setTimeout', 'clearTimeout', 'Date'], shouldAdvanceTime: false, advanceTimeDelta: 5 })
  const done = new Promise(resolve => setTimeout(resolve, 2))
  expect(time.getTimerCount()).toBe(1)
  await time.advanceTimersByTimeAsync(2)
  await done
  expect(time.getMockedSystemTime()).toBe(102)
  expect(time.now()).toBe(102)
  time.useRealTimers()
})
it('real advancement', async () => {
  time.useFakeTimers({ shouldAdvanceTime: true, advanceTimeDelta: 5 })
  await new Promise(resolve => setTimeout(resolve, 10))
  time.useRealTimers()
})
it('expression body', () => time.useFakeTimers())`
  const result = transform(source)
  expect(result.notes).toEqual([])
  expect(result.code).toContain("apis: ['setTimeout', 'Date']")
  expect(result.code).toContain('advanceWithRealTime: 5')
  const dir = tempProject(t)
  writeFileSync(join(dir, 'package.json'), '{"type":"module"}')
  writeFileSync(join(dir, 'options.intent.ts'), result.code)
  expect((await runEvents(dir)).code).toBe(0)
  for (const options of ["{ toFake: ['performance'] }", '{ toFake: apis }', '{ ...options }', '{ unknown: true }']) {
    expect(transform(`it('manual', () => vi.useFakeTimers(${options}))`).notes).toHaveLength(1)
  }
  expect(transform("describe('suite', () => { vi.useFakeTimers(); it('test', () => {}) })").notes).toHaveLength(1)
})

for (const framework of ['vi', 'jest']) {
  const source = (name: string) => framework === 'vi' ? fixture(name) : fixture(name).replaceAll('vitest', '@jest/globals').replaceAll(/\bvi\b/g, 'jest')

  intent(`${framework} mocks convert and run with Intended`, async (_, t) => {
    const dir = tempProject(t)
    writeFileSync(join(dir, 'package.json'), '{"type":"module"}')
    if (framework === 'vi') {
      const vitest = fileURLToPath(new URL('../../../node_modules/vitest', import.meta.url))
      symlinkSync(vitest, join(dir, 'node_modules/vitest'), process.platform === 'win32' ? 'junction' : 'dir')
      writeFileSync(join(dir, 'mocks.test.ts'), source('mocks'))
      const out = execFileSync(process.execPath, [join(vitest, 'vitest.mjs'), 'run', '--maxWorkers', '1'], { cwd: dir, encoding: 'utf8', env: { ...process.env, NO_COLOR: '1', FORCE_COLOR: '0' } })
      expect(out).toContain('2 passed')
    }
    const result = transform(source('mocks'), 'mocks.test.ts')
    expect(result.notes).toEqual([])
    expect(result.code).toContain("import { mock } from 'node:test'")
    expect(result.code).toContain('t.mock.fn(')
    expect(result.code).toContain("t.mock.method(service, 'read')")
    expect(result.code).toContain('t.clock.install()')
    expect(result.code).toContain('t.clock.tick(19)')
    expect(result.code).toContain('t.mock.restoreAll()')
    expect(result.code).toContain('t.clock.uninstall()')
    expect(result.code).toContain('mock.restoreAll()')
    expect(result.code).not.toMatch(new RegExp(`\\b${framework}\\.`))
    writeFileSync(join(dir, 'mocks.intent.ts'), result.code)
    const run = await runEvents(dir, ['--workers', '1'])
    expect(run.code).toBe(0)
    expect(run.events.at(-1)).toMatchObject({ type: 'run:end', passed: 2, failed: 0 })
  })

  intent(`${framework} creation chains, standalone methods and call metadata convert`, async (_, t) => {
    const result = transform(source('mock-mappings'))
    expect(result.notes).toEqual([])
    expect(result.code).toContain('t.mock.fn()')
    expect(result.code).toContain('t.mock.fn((n: number) => n + 1)')
    expect(result.code).toContain('t.mock.fn(() => (3))')
    expect(result.code).toContain('t.mock.fn(() => 4)')
    expect(result.code).toContain('t.mock.fn(async () => (5))')
    expect(result.code).toContain('t.mock.fn(async () => { throw value')
    expect(result.code).toContain('spy.mock.mockImplementation(() => 2)')
    expect(result.code).toContain('spy.mock.resetCalls()')
    expect(result.code).toContain('once.mock.mockImplementationOnce(() => 4)')
    expect(result.code).toContain('.mock.mockImplementationOnce(() => (value')
    expect(result.code).toContain('impl.mock.calls.map((c) => c.arguments)[0][0]')
    expect(result.code).toContain('impl.mock.calls.length')
    expect(result.code).toContain('impl.mock.calls.at(-1)?.arguments')
    expect(result.code).not.toContain("from 'node:test'")
    const dir = tempProject(t)
    writeFileSync(join(dir, 'package.json'), '{"type":"module"}')
    writeFileSync(join(dir, 'mappings.intent.ts'), result.code)
    const run = await runEvents(dir)
    expect(run.events.at(-1)).toMatchObject({ type: 'run:end', passed: 2, failed: 0 })
    expect(run.code).toBe(0)
  })

  intent(`${framework} unsafe mocks are inert TODOs, each note on its line of the converted file`, async (_, t) => {
    const input = source('mock-todos')
    const result = transform(input)
    expect(result.notes.length).toBe(framework === 'vi' ? 33 : 35)
    expect(result.code.match(/TODO\(intended\)/g)?.length).toBe(framework === 'vi' ? 33 : 35)
    // Each TODO comment opens on the line above the original code the note points at.
    const lines = result.code.split('\n')
    expect(result.notes.filter((n) => !lines[n.line - 2]!.includes('TODO(intended)'))).toEqual([])
    expect(result.notes.some((n) => n.message.includes('call index, not a queue'))).toBe(true)
    expect(result.notes.some((n) => n.message.includes('throw undefined'))).toBe(true)
    expect(result.notes.some((n) => n.message.includes('declaration/worker-scoped'))).toBe(true)
    const dir = tempProject(t)
    writeFileSync(join(dir, 'package.json'), '{"type":"module"}')
    writeFileSync(join(dir, 'todos.intent.ts'), result.code)
    expect((await runEvents(dir)).code).toBe(0)
  })
}

intent('global frameworks, import aliases and CommonJS mocks are recognized', () => {
  for (const name of ['vi', 'jest']) {
    expect(transform(`it('works', () => { ${name}.fn() })`).code).toContain('t.mock.fn()')
    const from = name === 'vi' ? 'vitest' : '@jest/globals'
    const esm = transform(`import { ${name} as api, it } from '${from}'\nit('works', () => { api.fn() })`)
    expect(esm.notes).toEqual([])
    expect(esm.code).toContain('t.mock.fn()')
    const cjs = transform(`const { ${name}: api } = require('${from}')\nconst fn = api.fn()\nit('works', () => { fn() })`, 'file.cjs')
    expect(cjs.notes).toEqual([])
    expect(cjs.code).toContain("const { mock } = require('node:test')")
    expect(cjs.code).toContain('const fn = mock.fn()')
  }
})

intent('local vi and jest bindings are left alone and generated names avoid collisions', () => {
  const source = "const vi = { fn: () => 1 }\nit('local', () => { vi.fn() })"
  expect(transform(source).code).toContain('vi.fn()')
  const result = transform("const mock = 1\nit('names', () => { const t = 2; vi.fn() })")
  expect(result.code).toContain('(_, t1) =>')
  expect(result.code).toContain('t1.mock.fn()')
  expect(result.notes).toEqual([])
})

intent('table tests and done callbacks receive tools without losing their original arguments', async (_, t) => {
  const source = `it.each([[1, 2]])('row %i', (a, b) => { const fn = vi.fn(); fn(a, b); expect(fn).toHaveBeenCalledWith(1, 2) })
it.each([{ n: 3 }])('object $n', ({ n }) => { expect(vi.fn(() => n)()).toBe(3) })
it.each([4])('bare %i', n => expect(vi.fn(() => n)()).toBe(4))
it('callback', done => { const fn = vi.fn(done); fn() })
beforeEach(done => { vi.fn()(); done() })
`
  const result = transform(source, 'args.test.js')
  expect(result.notes).toEqual([])
  const dir = tempProject(t)
  writeFileSync(join(dir, 'package.json'), '{"type":"module"}')
  writeFileSync(join(dir, 'args.intent.js'), result.code)
  const run = await runEvents(dir)
  expect(run.events.at(-1)).toMatchObject({ type: 'run:end', passed: 4, failed: 0 })
})

intent('Mocha this bindings and explicit this parameters keep tools in their second runtime slot', async (_, t) => {
  const result = transform(`beforeEach(function () { this.fn = vi.fn() })
it('implicit this', function () { this.fn(); expect(this.fn).toHaveBeenCalled(); vi.fn() })
it('explicit this', function (this: any) { this.fn(); expect(this.fn).toHaveBeenCalled(); vi.fn() })`)
  expect(result.notes).toEqual([])
  expect(result.code).toContain("function (this: any, _: unknown, t: import('intended').Tools)")
  const dir = tempProject(t)
  writeFileSync(join(dir, 'package.json'), '{"type":"module"}')
  writeFileSync(join(dir, 'this.intent.ts'), result.code)
  const run = await runEvents(dir)
  expect(run.events.at(-1)).toMatchObject({ type: 'run:end', passed: 2, failed: 0 })
})

intent('once queues, aliases and repeatable callbacks require explicit call indices', () => {
  const source = `it('once', () => {
  const fn = vi.fn()
  const alias = fn
  fn.mockReturnValueOnce(1)
  alias.mockImplementationOnce(() => 2)
  const loop = vi.fn()
  for (let i = 0; i < 2; i++) loop.mockReturnValueOnce(i)
  const callback = vi.fn()
  ;[1, 2].forEach(() => { callback.mockReturnValueOnce(3) })
})`
  expect(located(transform(source))).toEqual([[6, 'fn.mockReturnValueOnce(1)'], [9, 'alias.mockImplementationOnce(() => 2)'], [13, 'loop.mockReturnValueOnce(i)'], [17, 'callback.mockReturnValueOnce(3)']])
})

intent('repeated timer setup is reported and discarded creation chains need no tracker', () => {
  const repeated = transform("beforeEach(() => { vi.useFakeTimers() })\nit('timers', () => { vi.useFakeTimers() })")
  expect(located(repeated)).toEqual([[7, 'vi.useFakeTimers()']])
  expect(repeated.notes[0]!.message).toContain('already enabled')
  const chain = transform("const fn = vi.fn().mockReturnValueOnce(1)\nit('todo', () => {})")
  expect(chain.notes).toHaveLength(1)
  expect(chain.code).not.toContain("from 'node:test'")
})

intent('a Date-only clock can set a number or Date without changing timer deadlines', async (_, t) => {
  expect(transform("it('options', () => { jest.useFakeTimers({ toFake: ['Date'] }) })").notes).toHaveLength(0)
  const source = `it('date', () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(100)
  expect(Date.now()).toBe(100)
  vi.setSystemTime(new Date(200))
  expect(Date.now()).toBe(200)
  vi.useRealTimers()
})`
  const result = transform(source)
  expect(result.notes).toEqual([])
  expect(result.code).toContain('t.clock.setTime(100)')
  expect(result.code).toContain('t.clock.setTime(new Date(200))')
  const dir = tempProject(t)
  writeFileSync(join(dir, 'package.json'), '{"type":"module"}')
  writeFileSync(join(dir, 'date.intent.ts'), result.code)
  expect((await runEvents(dir)).code).toBe(0)
})

intent('converted mocks and timers do not leak across files in one worker', async (_, t) => {
  const dir = tempProject(t)
  writeFileSync(join(dir, 'package.json'), '{"type":"module"}')
  writeFileSync(join(dir, 'original.ts'), 'export const original = { max: Math.max, timeout: setTimeout, date: Date }\n')
  const first = transform(`import { original } from './original.ts'
export const shared = vi.fn(() => 1)
vi.useFakeTimers()
vi.spyOn(Math, 'max')
it('patches globals', () => {
  shared.mockImplementation(() => 2)
  const max = vi.spyOn(Math, 'max')
  max.mockImplementation(() => 99)
  vi.useFakeTimers()
  setTimeout(() => { throw new Error('leaked timer') }, 100)
  expect(Math.max(1, 2)).toBe(99)
  expect(setTimeout).not.toBe(original.timeout)
})`, 'a.test.ts')
  expect(located(first)).toEqual([[8, 'vi.useFakeTimers()'], [11, "vi.spyOn(Math, 'max')"]])
  writeFileSync(join(dir, 'a.intent.ts'), first.code)
  writeFileSync(join(dir, 'b.intent.ts'), `import { intent, expect } from 'intended'
import { original } from './original.ts'
import { shared } from './a.intent.ts'
if (Math.max !== original.max || setTimeout !== original.timeout || Date !== original.date) throw new Error('leak during discovery')
intent('globals are restored', async (_, t) => {
  expect(Math.max).toBe(original.max)
  expect(setTimeout).toBe(original.timeout)
  expect(Date).toBe(original.date)
  expect(shared()).toBe(1)
  t.clock.install({ apis: ['setTimeout'] })
  t.clock.tick(100)
})`)
  const run = await runEvents(dir, ['--workers', '1'])
  expect(run.events.at(-1)).toMatchObject({ type: 'run:end', passed: 2, failed: 0 })
  expect(run.code).toBe(0)
})

intent("the added context parameter never shadows a file's own `_` (lodash-style imports)", () => {
  const source = "import * as _ from 'radashi'\nimport { vi, test, expect } from 'vitest'\ntest('spies', () => {\n  const spy = vi.fn((a: number) => a)\n  expect(_.identity(spy(1))).toBe(1)\n})\n"
  const { code } = transform(source, 'lodash.test.ts')
  expect(code).toContain("intent('spies', (_1, t) => {")
  expect(code).toContain('_.identity(spy(1))')
})

intent('spyOn chained with a return value or implementation becomes t.mock.method with that implementation', async (_, t) => {
  const source = "import { vi, test, expect } from 'vitest'\nconst config = { level: () => 1, load: async () => 'disk', seed: () => 1 }\nlet next = 7\ntest('mocked', async () => {\n  vi.spyOn(Math, 'random').mockReturnValue(0.5)\n  vi.spyOn(config, 'level').mockImplementation(() => 3)\n  vi.spyOn(config, 'load').mockResolvedValue('cache')\n  vi.spyOn(config, 'seed').mockReturnValue(next)\n  next = 9\n  expect(Math.random()).toBe(0.5)\n  expect(config.level()).toBe(3)\n  expect(await config.load()).toBe('cache')\n  expect(config.seed()).toBe(7)\n})\ntest('restored', () => expect(config.level()).toBe(1))\n"
  const { code, notes } = transform(source, 'spy.test.ts')
  expect(notes).toEqual([])
  expect(code).toContain("t.mock.method(Math, 'random', () => (0.5))")
  const dir = tempProject(t)
  writeFileSync(join(dir, 'package.json'), '{"type":"module"}')
  writeFileSync(join(dir, 'spy.intent.ts'), code)
  const run = await runEvents(dir)
  expect(run.events.at(-1)).toMatchObject({ type: 'run:end', passed: 2, failed: 0 })
})

intent('clearAllMocks resets every shared spy, keeping implementations, and stays a TODO when a shared spy has no name', async (_, t) => {
  const source = `import { describe, afterEach, test, expect, vi } from 'vitest'
const top = vi.fn(() => 1)
describe('suite', () => {
  const inner = vi.fn()
  afterEach(() => {
    vi.clearAllMocks()
  })
  for (const n of [1, 2]) {
    test('call ' + n, () => {
      const local = vi.fn()
      local()
      inner()
      expect(top()).toBe(1)
      expect(top).toHaveBeenCalledTimes(1)
      expect(inner).toHaveBeenCalledTimes(1)
    })
  }
})
`
  const { code, notes } = transform(source, 'clear.test.ts')
  expect(notes).toEqual([])
  expect(code).toContain('top.mock.resetCalls(); inner.mock.resetCalls()')
  const dir = tempProject(t)
  writeFileSync(join(dir, 'package.json'), '{"type":"module"}')
  writeFileSync(join(dir, 'clear.intent.ts'), code)
  const run = await runEvents(dir)
  expect(run.events.at(-1)).toMatchObject({ type: 'run:end', passed: 2, failed: 0 })
  const unnamed = transform("import { afterEach, test, vi } from 'vitest'\nconst handlers = [vi.fn()]\nafterEach(() => { vi.clearAllMocks() })\ntest('x', () => handlers[0]())\n", 'unnamed.test.ts')
  expect(unnamed.notes).toEqual([{ line: 10, message: expect.stringContaining('clearAllMocks: a spy shared across tests has no name in scope') }])
  expect(located(unnamed)).toEqual([[10, 'vi.clearAllMocks()']])
})
