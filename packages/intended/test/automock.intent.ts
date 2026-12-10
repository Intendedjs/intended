import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { automock, intent, expect } from 'intended'
import { runEvents, tempProject } from './helpers.ts'

for (const pool of ['threads', 'processes'] as const) {
  intent(`automock replaces ESM and CommonJS functions with isolated Node spies (${pool})`, async (_, t) => {
    const dir = tempProject(t)
    const files = {
      'package.json': '{"type":"module"}',
      'intended.config.ts': `export default { pool: '${pool}', workers: 1 }`,
      'db.ts': `export const save = (value: string): string => { throw new Error('real save called') }
export const rate = 2
export default { save, nested: { save }, items: [save] }
`,
      'legacy.cjs': "module.exports = function legacy(value) { throw new Error('real legacy called') }; module.exports.extra = () => { throw new Error('real extra called') }",
      'app.ts': "import { save, rate } from './db.ts'; export const checkout = (value: string) => [save(value), rate]",
      'legacy-view.ts': "import legacy, { extra } from './legacy.cjs'; export const call = () => [legacy('x'), extra()]",
      'modulefn.ts': "export default function main() { throw new Error('real ESM main called') }; export const extra = () => { throw new Error('real ESM extra called') }",
      'module-app.cjs': "module.exports = () => require('./modulefn.ts').extra()",
      'legacy-app.cjs': "module.exports = value => require('./legacy.cjs')(value)",
      'auto.intent.ts': `import { intent, expect, mockImport, automock } from 'intended'
import * as real from './db.ts'
const db = automock(real)
const app = await mockImport('./app.ts', { './db.ts': db })
intent('shared spies, nested values, constants and empty arrays', () => {
  expect(app.checkout('a')).toEqual([undefined, 2])
  expect(db.save).toHaveBeenCalledWith('a')
  expect(db.default.save).toBe(db.save)
  expect(db.default.nested.save).toBe(db.save)
  expect(db.default.items).toEqual([])
  db.save.mock.mockImplementation(value => 'saved ' + value)
  expect(app.checkout('b')).toEqual(['saved b', 2])
})
intent('the helper is also a module factory and each call creates new spies', async () => {
  const one = await mockImport('./app.ts', { './db.ts': automock })
  const two = await mockImport('./app.ts', { './db.ts': automock })
  expect(one.checkout('x')).toEqual([undefined, 2])
  expect(two.checkout('y')).toEqual([undefined, 2])
  expect(db.save).toHaveBeenCalledTimes(2)
  expect(real.default.items).toHaveLength(1)
})
intent('CommonJS default functions are automocked too', async () => {
  const app = await mockImport('./legacy-app.cjs', { './legacy.cjs': automock })
  expect(app.default('x')).toBe(undefined)
  const legacy = automock(await import('./legacy.cjs'))
  expect(legacy.extra).toBe(legacy.default.extra)
  const direct = await mockImport('./legacy-app.cjs', { './legacy.cjs': legacy })
  expect(direct.default('y')).toBe(undefined)
  expect(legacy.default).toHaveBeenCalledWith('y')
  const view = await mockImport('./legacy-view.ts', { './legacy.cjs': legacy })
  expect(view.call()).toEqual([undefined, undefined])
  const esm = await mockImport('./module-app.cjs', { './modulefn.ts': automock })
  expect(esm.default()).toBe(undefined)
})
`,
    }
    for (const [file, source] of Object.entries(files)) {
      mkdirSync(join(dir, file, '..'), { recursive: true })
      writeFileSync(join(dir, file), source)
    }
    const run = await runEvents(dir)
    expect(run.events.filter(e => e.type === 'run:error')).toEqual([])
    expect(run.events.filter(e => e.type === 'intent:end' && e.status !== 'passed')).toEqual([])
    expect(run.events.at(-1)).toMatchObject({ passed: 3, failed: 0 })
    expect(run.code).toBe(0)
    expect(run.stderr).toBe('')
  })
}

intent('automock keeps cycles and symbols without invoking getters or mutating the original', () => {
  let calls = 0
  const key = Symbol('method')
  const method = () => { calls++; return 1 }
  const original: { method: typeof method; self?: unknown; readonly value: number; [key]: typeof method } = {
    method, [key]: method,
    get value() { calls++; return 2 },
  }
  original.self = original
  Object.freeze(original)
  const mocked = automock(original)
  expect(calls).toBe(0)
  expect(mocked.self).toBe(mocked)
  expect(mocked[key]).toBe(mocked.method)
  expect(mocked.method()).toBe(undefined)
  expect(mocked.value).toBe(undefined)
  expect(mocked.method).toHaveBeenCalledTimes(1)
  expect(calls).toBe(0)
  expect(original.method()).toBe(1)
  expect(calls).toBe(1)
  expect(automock(original).method).not.toBe(mocked.method)
})

intent('automock replaces constructors, inherited methods, static methods and accessor functions', () => {
  let calls = 0
  class Base {
    inherited() { calls++; return 1 }
  }
  class Service extends Base {
    constructor(_name: string) { super(); calls++ }
    static create() { calls++; return new Service('real') }
    send(value: number) { calls++; return value + 1 }
    get secret() { calls++; return 42 }
  }
  const MockedService = automock(Service)
  const service = new MockedService('mock')
  expect(calls).toBe(0)
  expect(service.send(1)).toBe(undefined)
  expect(service.inherited()).toBe(undefined)
  expect(service.secret).toBe(undefined)
  expect(MockedService.create()).toBe(undefined)
  expect(MockedService).toHaveBeenCalledWith('mock')
  expect(service.send).toHaveBeenCalledWith(1)
  service.send.mock.mockImplementation(value => value * 2)
  expect(service.send(3)).toBe(6)
  expect(MockedService.name).toBe('Service')
  expect(MockedService.length).toBe(0)
  expect(calls).toBe(0)
})
