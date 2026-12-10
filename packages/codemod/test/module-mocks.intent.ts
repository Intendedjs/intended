import { mkdirSync, writeFileSync } from 'node:fs'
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
  return { code, notes, run: await runEvents(dir) }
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
    "import { a } from './a'\nvi.mock('./b')\nvi.mock('./c', () => ({}))\ntest('x', () => {})\n",
    "import { a } from './a'\ntest('x', () => { vi.mock('./b', () => ({})) })\n",
    "import { a } from './a'\nconst real = vi.hoisted(() => 1)\nvi.mock('./b', () => ({ real }))\ntest('x', () => {})\n",
    "import { a } from './a'\njest.mock('./b', () => ({ f: () => jest.requireActual('./b').f }))\ntest('x', () => {})\n",
  ]) {
    const { code, notes } = transform(source, 'x.test.ts')
    expect(code).not.toContain('await mockImport(')
    expect(notes.length).toBeGreaterThan(0)
  }
})
