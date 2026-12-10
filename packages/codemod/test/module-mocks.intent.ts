import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { fileURLToPath } from 'node:url'
import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { intent, expect, type Tools } from 'intended'
import { transform } from '@intendedjs/codemod'
import { runEvents, tempProject } from '../../intended/test/helpers.ts'

const project: Record<string, string> = {
  'package.json': '{"type":"module"}',
  'intended.config.ts': 'export default { resolveExtensions: true }',
  'node_modules/axios/package.json': '{"name":"axios","type":"module","exports":"./index.js"}',
  'node_modules/axios/index.js': "export default { get: () => 'real axios' }\n",
  'db.ts': 'export const save = (row: string): string => `saved ${row} for real`\nexport const load = () => \'real load\'\n',
  'prices.ts': "export const rate = 1\nexport const currency = 'EUR'\n",
  'checkout.ts': [
    "import { save } from './db'",
    "import { rate, currency } from './prices'",
    "import axios from 'axios'",
    'export const checkout = (row: string) => `${save(row)} ${rate * 10} ${currency} ${axios.get(\'/x\')}`',
  ].join('\n') + '\n',
}

// Passes under Vitest 5.1 as written.
const vitest = `import { describe, it, expect, vi, beforeEach } from 'vitest'
import { checkout } from './checkout'
import { save } from './db'
import axios from 'axios'

vi.mock('./db', () => ({ save: vi.fn(() => 'saved') }))
vi.mock('axios', () => ({ default: { get: vi.fn(() => 'fake axios') } }))
vi.mock('./prices', async (importOriginal) => ({ ...(await importOriginal<typeof import('./prices')>()), rate: 2 }))

describe('checkout', () => {
  beforeEach(() => {
    vi.mocked(save).mockClear()
  })
  it('uses every mock', () => {
    expect(checkout('a')).toBe('saved 20 EUR fake axios')
    expect(save).toHaveBeenCalledWith('a')
    expect(axios.get).toHaveBeenCalledTimes(1)
  })
  it('can change a mock per test', () => {
    vi.mocked(save).mockReturnValue('ok')
    expect(checkout('b')).toBe('ok 20 EUR fake axios')
    expect(save).toHaveBeenCalledTimes(1)
  })
})
`

const jest = `import { checkout } from './checkout'
import { save, load } from './db'
jest.mock('./db', () => ({ ...jest.requireActual('./db'), save: jest.fn(() => 'saved') }))
test('a partial mock keeps the real exports it does not replace', () => {
  expect(checkout('a')).toBe('saved 10 EUR real axios')
  expect(load()).toBe('real load')
})
`

const run = async (t: Tools, source: string) => {
  const { code, notes } = transform(source, 'checkout.test.ts')
  const dir = tempProject(t)
  for (const [name, text] of Object.entries({ ...project, 'checkout.intent.ts': code })) {
    mkdirSync(join(dir, name, '..'), { recursive: true })
    writeFileSync(join(dir, name), text)
  }
  return { dir, code, notes, run: await runEvents(dir) }
}

intent('file-level vi.mock becomes mockImport, and the converted suite passes', async (_, t) => {
  const { code, notes, run: result } = await run(t, vitest)
  expect(notes).toEqual([])
  expect(code).toContain('const [{ checkout }] = await mockImport(["./checkout"], { "./db": dbMock, "axios": axiosMock, "./prices": pricesMock })')
  expect(code).toContain('const { save } = dbMock')
  expect(code).not.toContain('vi.')
  expect(result.events.filter((e) => e.type === 'run:error')).toEqual([])
  expect(result.events.at(-1)).toMatchObject({ type: 'run:end', passed: 2, failed: 0 })
})

intent('jest.requireActual in a factory reads the real module', async (_, t) => {
  const { code, notes, run: result } = await run(t, jest)
  expect(notes).toEqual([])
  expect(code).toContain("const dbMock = await (async () => ({ ...(await import('./db')), save: mock.fn(() => 'saved') }))()")
  expect(result.events.at(-1)).toMatchObject({ type: 'run:end', passed: 1, failed: 0 })
})

intent('module mocks that cannot convert exactly stay TODOs, and so do the rest of the file', () => {
  for (const source of [
    "import { a } from './a'\nvi.mock(path)\nvi.mock('./c', () => ({}))\ntest('x', () => {})\n",
    "import { a } from './a'\ntest('x', () => { vi.mock('./b', () => ({})) })\n",
    "import { a } from './a'\nconst real = helper(vi.hoisted(() => 1))\nvi.mock('./b', () => ({ real }))\ntest('x', () => {})\n",
    "import { a } from './a'\njest.mock('./b', () => ({ f: () => jest.requireActual('./b').f }))\ntest('x', () => {})\n",
  ]) {
    const { code, notes } = transform(source, 'x.test.ts')
    expect(code).not.toContain('await mockImport(')
    expect(notes.length).toBeGreaterThan(0)
  }
})

for (const framework of ['vi', 'jest']) {
  intent(`${framework}.mock without a factory becomes automock and the converted suite runs`, async (_, t) => {
    const source = `${framework === 'vi' ? "import { test, expect, vi, beforeEach } from 'vitest'" : ''}
import { checkout } from './checkout'
import { save } from './db'
import axios from 'axios'
const client: { get: (url: string) => string } = axios
${framework}.mock('./db')
${framework}.mock('axios')
beforeEach(() => {
  ${framework}.mocked(save).mockClear()
  save.mockReturnValue('automatic')
  ${framework}.mocked(client.get).mockReturnValue('automatic axios')
})
test('configures and observes automocked functions', () => {
  expect(checkout('x')).toBe('automatic 10 EUR automatic axios')
  expect(save).toHaveBeenCalledWith('x')
  expect(axios.get).toHaveBeenCalledTimes(1)
})
`
    const { dir, code, notes, run: result } = await run(t, source)
    expect(notes).toEqual([])
    expect(code).toContain('automock')
    expect(code).not.toContain(`${framework}.`)
    expect(result.events.filter(e => e.type === 'run:error')).toEqual([])
    expect(result.events.at(-1)).toMatchObject({ passed: 1, failed: 0 })
    if (framework === 'vi') {
      const vitest = fileURLToPath(new URL('../../../node_modules/vitest', import.meta.url))
      symlinkSync(vitest, join(dir, 'node_modules/vitest'), process.platform === 'win32' ? 'junction' : 'dir')
      writeFileSync(join(dir, 'checkout.test.ts'), source)
      const original = await promisify(execFile)(process.execPath, [join(vitest, 'vitest.mjs'), 'run', '--maxWorkers', '1'], {
        cwd: dir, env: { ...process.env, NO_COLOR: '1', FORCE_COLOR: '0' },
      })
      expect(original.stdout).toContain('1 passed')
    }
  })
}

intent('automock conversion handles namespace imports, mixed factories and helper-name collisions', async (_, t) => {
  const source = `import { test, expect, vi } from 'vitest'
import { checkout } from './checkout'
import * as db from './db'
const automock = 'original binding'
vi.mock('./db')
vi.mock('axios', () => ({ default: { get: vi.fn(() => 'axios factory') } }))
test('mixed mocks', () => {
  db.save.mockReturnValue('automatic')
  expect(checkout('x')).toBe('automatic 10 EUR axios factory')
  expect(db.save).toHaveBeenCalledWith('x')
  expect(automock).toBe('original binding')
})
`
  const { code, notes, run: result } = await run(t, source)
  expect(notes).toEqual([])
  expect(code).toContain('automock as automock2')
  expect(result.events.at(-1)).toMatchObject({ passed: 1, failed: 0 })
})

intent('automock aliases do not silently turn a shared once queue into separate Node call indices', () => {
  const source = `import { test, vi } from 'vitest'
import { save as first } from './db'
import { save as second } from './db'
vi.mock('./db')
test('queued aliases', () => {
  first.mockReturnValueOnce('first')
  second.mockReturnValueOnce('second')
})
`
  const { notes } = transform(source, 'aliases.test.ts')
  expect(notes).toHaveLength(2)
  for (const note of notes) expect(note.message).toContain('Node once targets a call index, not a queue')
})

intent('doMock, resetModules and unmock TODOs point to reusable generation patterns', () => {
  for (const nested of [false, true]) {
    const calls = "vi.doMock('./db', () => ({})); vi.resetModules(); vi.unmock('./db')"
    const source = `import { test, vi } from 'vitest'\n${nested ? `test('changes', () => { ${calls} })` : `${calls}\ntest('changes', () => {})`}`
    const { notes } = transform(source, 'changes.test.ts')
    expect(notes).toHaveLength(3)
    expect(notes.find(n => n.message.startsWith('vi.doMock:'))?.message).toContain('reusable given step')
    expect(notes.find(n => n.message.startsWith('vi.resetModules:'))?.message).toContain('fresh local generation')
    expect(notes.find(n => n.message.startsWith('vi.unmock:'))?.message).toContain('existing imports stay mocked')
  }
})

for (const pool of ['threads', 'processes'] as const) {
  intent(`hoisted setup runs before factories and imports (${pool})`, async (_, t) => {
    const source = `import { test, expect, vi } from 'vitest'
import { checkout } from './checkout'
import { save } from './db'
vi.mock('./db', () => ({ save: setup.save }))
const setup = vi.hoisted(() => ({ save: vi.fn(() => 'hoisted') }))
const asyncSetup = await vi.hoisted(async () => ({ suffix: await Promise.resolve('ready') }))
vi.hoisted(() => { globalThis.__hoistedOrder = 'before imports' })
test('uses later hoisted bindings and later closure bindings', () => {
  expect(checkout('a')).toBe('hoisted 10 EUR real axios')
  expect(save).toHaveBeenCalledWith('a')
  expect(asyncSetup.suffix).toBe('ready')
  expect(globalThis.__hoistedOrder).toBe('before imports')
})
`
    const { dir, notes } = await run(t, source)
    writeFileSync(join(dir, 'checkout.ts'), `if (globalThis.__hoistedOrder !== 'before imports') throw new Error('setup ran after imports')\n${project['checkout.ts']}`)
    expect(notes).toEqual([])
    const result = await runEvents(dir, ['--pool', pool])
    expect(result.events.filter(e => e.type === 'run:error')).toEqual([])
    expect(result.events.at(-1)).toMatchObject({ passed: 1, failed: 0 })
    if (pool === 'threads') {
      const vitest = fileURLToPath(new URL('../../../node_modules/vitest', import.meta.url))
      symlinkSync(vitest, join(dir, 'node_modules/vitest'), process.platform === 'win32' ? 'junction' : 'dir')
      writeFileSync(join(dir, 'checkout.test.ts'), source)
      const original = await promisify(execFile)(process.execPath, [join(vitest, 'vitest.mjs'), 'run', '--maxWorkers', '1'], { cwd: dir })
      expect(original.stdout).toContain('1 passed')
    }
  })
}

intent('module factories keep deferred references to later ordinary declarations', async (_, t) => {
  const source = `import { test, expect, vi } from 'vitest'
import { checkout } from './checkout'
vi.mock('./db', () => ({ save: () => later }))
const { deferred } = vi.hoisted(() => ({ deferred: () => later }))
const later = 'later binding'
test('later binding', () => { expect(checkout('a')).toBe('later binding 10 EUR real axios'); expect(deferred()).toBe(later) })`
  const { dir, notes, run: result } = await run(t, source)
  expect(notes).toEqual([])
  expect(result.events.at(-1)).toMatchObject({ passed: 1, failed: 0 })
  expect((await runEvents(dir, ['--pool', 'processes'])).events.at(-1)).toMatchObject({ passed: 1, failed: 0 })
  const vitest = fileURLToPath(new URL('../../../node_modules/vitest', import.meta.url))
  symlinkSync(vitest, join(dir, 'node_modules/vitest'), process.platform === 'win32' ? 'junction' : 'dir')
  writeFileSync(join(dir, 'checkout.test.ts'), source)
  const original = await promisify(execFile)(process.execPath, [join(vitest, 'vitest.mjs'), 'run', '--maxWorkers', '1'], { cwd: dir })
  expect(original.stdout).toContain('1 passed')
})

intent('unsafe hoisted setup and eager reads of ordinary bindings stay TODOs', () => {
  for (const setup of [
    "const later = vi.fn(); vi.mock('./db', () => ({ save: later }))",
    "vi.mock('./db', () => ({ save: later })); const later = vi.fn()",
    "const setup = vi.hoisted(() => imported); vi.mock('./db', () => setup)",
    "const ordinary = 1; const setup = vi.hoisted(() => ordinary); vi.mock('./db', () => setup)",
    "const first = vi.hoisted(() => second); const second = vi.hoisted(() => ({})); vi.mock('./db', () => first)",
    "test('nested', () => { vi.hoisted(() => ({})) }); vi.mock('./db', () => ({}))",
    "const setup = vi.hoisted(callback); vi.mock('./db', () => setup)",
  ]) {
    const { code, notes } = transform(`import { test, vi } from 'vitest'\nimport { imported } from './db'\n${setup}\ntest('x', () => {})`, 'unsafe.test.ts')
    expect(code).not.toContain('await mockImport(')
    expect(notes.length).toBeGreaterThan(0)
  }
})

intent('hoisted setup without module mocks preserves destructuring, order and async execution', async (_, t) => {
  const source = `import { test, expect, vi } from 'vitest'
const { first } = vi.hoisted((): Later => ({ first: 1 }))
type Later = { first: number }
const second = await vi.hoisted(async () => first + await Promise.resolve(1))
test('setup', () => { expect(second).toBe(2) })`
  const { notes, run: result } = await run(t, source)
  expect(notes).toEqual([])
  expect(result.events.at(-1)).toMatchObject({ passed: 1, failed: 0 })
})
