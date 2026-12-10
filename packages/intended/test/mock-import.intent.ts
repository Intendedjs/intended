import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { intent, expect, feature } from 'intended'
import { runEvents, tempProject } from './helpers.ts'

const files: Record<string, string> = {
  'package.json': '{"type":"module"}',
  'node_modules/fakepkg/package.json': '{"name":"fakepkg","type":"module","exports":"./index.js"}',
  'node_modules/fakepkg/index.js': "export const hi = () => 'real pkg'\n",
  'src/db.ts': "export const load = (): string => 'real db'\nexport const rate = 1\n",
  'src/service.ts': "import { load } from './db.ts'\nexport const fetchCart = () => load()\n",
  'src/legacy.cjs': "exports.load = require('./db-cjs.cjs').load\n",
  'src/db-cjs.cjs': "exports.load = () => 'real'\n",
  'src/store.ts': 'export const store = { items: [] as string[] }\n',
  'src/cart.ts': [
    "import { fetchCart } from './service.ts'",
    "import { rate } from './db.ts'",
    "import { store } from './store.ts'",
    "import { sep } from 'node:path'",
    "import { hi } from 'fakepkg'",
    'export const describe = () => `${fetchCart()} x${rate} ${sep} ${hi()}`',
    'export const add = (item: string) => store.items.push(item)',
    "export const fail = () => { throw new Error('cart broke') }",
  ].join('\n') + '\n',
  // Loads cart for real first, so the mocked tests below must not get this copy.
  'a-real.intent.ts': "import { intent, expect } from 'intended'\nimport { describe } from './src/cart.ts'\nintent('real cart', () => expect(describe()).toBe('real db x1 / real pkg'))\n",
  'b-mocked.intent.ts': `import { intent, expect, mockImport } from 'intended'
import { store as realStore } from './src/store.ts'
// File level, as a hoisted vi.mock becomes.
const [cart, { store }] = await mockImport(['./src/cart', './src/store.ts'], {
  './src/db.ts': (real) => ({ ...real, load: () => 'mocked db' }),
  'node:path': { sep: '|' },
  fakepkg: { hi: () => 'mocked pkg' },
})
intent('a mock two modules down, a built-in, a package, and a partial mock', () => {
  expect(cart.describe()).toBe('mocked db x1 | mocked pkg')
})
intent('entries of one call share their dependencies, apart from the real ones', () => {
  cart.add('pen')
  expect(store.items).toEqual(['pen'])
  expect(realStore.items).toEqual([])
})
intent('each call is its own generation, also inside an intent', async () => {
  const other = await mockImport('./src/cart.ts', { './src/db.ts': { load: () => 'other', rate: 2 } })
  expect(other.describe()).toBe('other x2 / real pkg')
  expect(cart.describe()).toBe('mocked db x1 | mocked pkg')
})
intent('stack traces name the file without the generation tag', () => {
  cart.fail()
})
intent('CommonJS requires see the generation mocks', async () => {
  const legacy = await mockImport('./src/legacy.cjs', { './src/db-cjs.cjs': { load: () => 'mocked cjs' } })
  expect(legacy.load()).toBe('mocked cjs')
  expect(legacy.default.load()).toBe('mocked cjs')
})
intent('a missing file is a clear error', async () => {
  await expect(mockImport('./src/nope.ts', {})).rejects.toThrow("mockImport: cannot find './src/nope.ts'")
})
`,
}

for (const pool of ['threads', 'processes'] as const) {
  feature(`mockImport in ${pool}`, () => {
    intent('mocks load the code under test fresh, never touching other files in the worker', async (_, t) => {
      const dir = tempProject(t)
      for (const [name, text] of Object.entries(files)) {
        mkdirSync(join(dir, name, '..'), { recursive: true })
        writeFileSync(join(dir, name), text)
      }
      writeFileSync(join(dir, 'intended.config.ts'), `export default { pool: '${pool}', workers: 1, resolveExtensions: true }`)
      const run = await runEvents(dir)
      expect(run.events.filter((e) => e.type === 'run:error')).toEqual([])
      const ends = run.events.filter((e) => e.type === 'intent:end') as { title: string; status: string; error?: { stack?: string } }[]
      expect(Object.fromEntries(ends.map((e) => [e.title, e.status]))).toEqual({
        'real cart': 'passed',
        'a mock two modules down, a built-in, a package, and a partial mock': 'passed',
        'entries of one call share their dependencies, apart from the real ones': 'passed',
        'each call is its own generation, also inside an intent': 'passed',
        'stack traces name the file without the generation tag': 'failed',
        'CommonJS requires see the generation mocks': 'passed',
        'a missing file is a clear error': 'passed',
      })
      const stack = ends.find((e) => e.status === 'failed')!.error!.stack!
      expect(stack).toContain('src/cart.ts:8')
      expect(stack).not.toContain('intended-gen')
      expect(run.stderr).toBe('')
    })
  })
}
