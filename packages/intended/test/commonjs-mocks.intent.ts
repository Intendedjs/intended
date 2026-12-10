import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { intent, expect, feature } from 'intended'
import { runEvents, tempProject } from './helpers.ts'

const files: Record<string, string> = {
  'package.json': '{"type":"module"}',
  'src/package.json': '{"type":"commonjs"}',
  'node_modules/cjs-package/package.json': '{"main":"index.cjs"}',
  'node_modules/cjs-package/index.cjs': 'module.exports = { value: 7 }',
  'src/db.cjs': "exports.load = () => 'real'; exports.rate = 2",
  'src/service.js': "exports.read = () => require('./db.cjs').load()",
  'src/state.cjs': 'exports.items = []',
  'src/cart.cjs': `const { read } = require('./service.js')
const { items } = require('./state.cjs')
exports.read = read
exports.add = item => items.push(item)
exports.pkg = require('cjs-package')
exports.file = __filename
exports.dirname = __dirname
exports.moduleFile = module.filename
exports.resolved = require.resolve('./state.cjs')
exports.cached = () => require.cache[require.resolve('./state.cjs')].exports
exports.requireAgain = () => module.require('./state.cjs')
exports.fail = () => { throw new Error('cjs failure') }
exports.childList = require('./child-list.cjs')
`,
  'src/a.cjs': "exports.name = 'a'; exports.b = require('./b.cjs')",
  'src/b.cjs': "exports.name = 'b'; exports.a = require('./a.cjs')",
  'src/names.cjs': "exports.value = 1; exports.mock = 2; exports.class = 3; exports['a-b'] = 4; exports._intended = 5",
  'src/coverage.cjs': `exports.branch = value => {
  if (value) return 1
  return 2
}
exports.unused = () => 3
`,
  'src/uncached.cjs': 'module.exports = { value: 9 }; delete require.cache[__filename]',
  'src/typed.cts': 'exports.value = (value: number): number => value + 1',
  'src/callable.cjs': 'module.exports = value => value + 1',
  'src/json.cjs': "module.exports = require('./data.json')",
  'src/data.json': '{"value":1}',
  'src/strict.cjs': `#!/usr/bin/env node
'use strict'
exports.strict = (function() { return this })()
`,
  'src/child-list.cjs': "const state = require('./state.cjs'); exports.hasChild = module.children.some(child => child.exports === state)",
  'src/retry.cjs': "try { require('./throws.cjs') } catch {}; exports.hasFailedChild = module.children.some(child => child.filename.endsWith('throws.cjs'))",
  'src/throws.cjs': "throw new Error('broken require')",
  'src/esm.mjs': "export const value = 'real esm'",
  'src/uses-esm.cjs': "exports.esm = require('./esm.mjs')",
  'src/builtins.cjs': "exports.value = require('path').sep; exports.file = require('node:fs').readFileSync('ignored', 'utf8'); exports.pkg = require('missing-package')",
  'src/partial.cjs': "exports.value = require('@db').load(); exports.rate = require('@db').rate",
  'src/view.mjs': "import cart from './cart.cjs'; export const read = cart.read",
  'real.intent.ts': `import { intent, expect } from 'intended'
import cart from './src/cart.cjs'
intent('real state stays real', () => { expect(cart.read()).toBe('real'); expect(cart.cached().items).toEqual([]) })
`,
  'mocked.intent.ts': `import { intent, expect, mockImport } from 'intended'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { dirname } from 'node:path'
const require = createRequire(import.meta.url)
const realCart = require('./src/cart.cjs')
const realCache = require.cache
const realPackage = require('cjs-package')
intent('separate generations, shared entries, paths, delayed requires and ordinary cache isolation', async () => {
  const [cart, state] = await mockImport(['./src/cart.cjs', './src/state.cjs'], { './src/db.cjs': { load: () => 'mock' } })
  const other = await mockImport('./src/cart.cjs', { './src/db.cjs': { load: () => 'other' } })
  expect(cart.read()).toBe('mock')
  expect(cart.childList.hasChild).toBe(true)
  expect(other.read()).toBe('other')
  expect(realCart.read()).toBe('real')
  cart.add('pen')
  expect(state.items).toEqual(['pen'])
  expect(cart.cached()).toBe(state.default)
  expect(cart.requireAgain()).toBe(state.default)
  expect(other.cached().items).toEqual([])
  expect(realCart.cached().items).toEqual([])
  expect(cart.file).toBe(fileURLToPath(new URL('./src/cart.cjs', import.meta.url)))
  expect(cart.moduleFile).toBe(cart.file)
  expect(cart.dirname).toBe(dirname(cart.file))
  expect(cart.resolved).toBe(require.resolve('./src/state.cjs'))
  expect(cart.pkg).toBe(realPackage)
  expect(require.cache).toBe(realCache)
  expect(require('./src/cart.cjs')).toBe(realCart)
})
intent('cycles, callable exports, strict directives and isolated JSON', async () => {
  const [a, b, fn, strict, json] = await mockImport(['./src/a.cjs', './src/b.cjs', './src/callable.cjs', './src/strict.cjs', './src/json.cjs'], {})
  expect(a.default.b).toBe(b.default)
  expect(b.default.a).toBe(a.default)
  expect(fn.default(2)).toBe(3)
  expect(strict.strict).toBe(undefined)
  json.default.value = 9
  expect((await mockImport('./src/json.cjs', {})).default.value).toBe(1)
})
intent('mocked builtins and missing packages require no real module', async () => {
  const result = await mockImport('./src/builtins.cjs', { 'node:path': { sep: 'mock sep' }, fs: { readFileSync: () => 'mock file' }, 'missing-package': { default: () => 'mock package' } })
  expect(result.value).toBe('mock sep')
  expect(result.file).toBe('mock file')
  expect(result.pkg()).toBe('mock package')
})
intent('partial CommonJS mocks and an ESM entry importing CommonJS', async () => {
  const partial = await mockImport('./src/partial.cjs', { './src/db.cjs': real => ({ ...real, load: () => 'partial' }) })
  expect(partial.value).toBe('partial')
  expect(partial.rate).toBe(2)
  const esm = await mockImport('./src/view.mjs', { './src/db.cjs': { load: () => 'esm to cjs' } })
  expect(esm.read()).toBe('esm to cjs')
})
intent('errors restore caches and unsupported mixed requires are explicit', async () => {
  expect((await mockImport('./src/retry.cjs', {})).hasFailedChild).toBe(false)
  await expect(mockImport('./src/throws.cjs', {})).rejects.toThrow('broken require')
  await expect(mockImport('./src/uses-esm.cjs', {})).rejects.toThrow('CommonJS cannot require a local ES module')
  expect(require('./src/cart.cjs')).toBe(realCart)
  expect((await mockImport('./src/cart.cjs', {})).read()).toBe('real')
})
intent('export names and CommonJS source coverage', async () => {
  const uncached = await mockImport('./src/uncached.cjs', {})
  expect(uncached.default.value).toBe(9)
  const typed = await mockImport('./src/typed.cts', {})
  expect(typed.value(2)).toBe(3)
  const names = await mockImport('./src/names.cjs', {})
  expect(names.default).toEqual({ value: 1, mock: 2, class: 3, 'a-b': 4, _intended: 5 })
  expect(names['a-b']).toBe(4)
  expect(names.class).toBe(3)
  const coverage = await mockImport('./src/coverage.cjs', {})
  expect(coverage.branch(true)).toBe(1)
})
intent('a CommonJS failure keeps its original location', async () => {
  const cart = await mockImport('./src/cart.cjs', {})
  cart.fail()
})
`,
}

for (const pool of ['threads', 'processes'] as const) {
  feature(`CommonJS mock generations in ${pool}`, () => {
    intent('native require semantics, generation isolation, error recovery and coverage', async (_, t) => {
      const dir = tempProject(t)
      for (const [file, source] of Object.entries(files)) {
        mkdirSync(join(dir, file, '..'), { recursive: true })
        writeFileSync(join(dir, file), source)
      }
      writeFileSync(join(dir, 'intended.config.ts'), `export default { pool: '${pool}', workers: 1, alias: { '@db': './src/db.cjs' } }`)
      const run = await runEvents(dir, ['--coverage'])
      expect(run.events.filter(e => e.type === 'run:error')).toEqual([])
      const failed = run.events.filter(e => e.type === 'intent:end' && e.status !== 'passed')
      expect(failed).toHaveLength(1)
      expect(failed[0]).toMatchObject({ title: 'a CommonJS failure keeps its original location', error: { loc: expect.stringMatching(/^src\/cart\.cjs:12:/) } })
      expect(run.events.at(-1)).toMatchObject({ passed: 7, failed: 1 })
      expect(run.stderr).toContain('coverage')
      expect(run.stderr).not.toContain('Warning')
      const lcov = readFileSync(join(dir, '.intended/coverage/lcov.info'), 'utf8')
      expect(lcov).toContain('src/cart.cjs')
      const sourceCoverage = lcov.split('end_of_record').find(record => record.includes('src/coverage.cjs'))!
      expect(sourceCoverage).toMatch(/^DA:2,[1-9]/m)
      expect(sourceCoverage).toContain('DA:3,0')
      expect(sourceCoverage).toMatch(/^FNDA:0,/m)
      expect(lcov).not.toContain('intended-commonjs')
      expect(lcov).not.toContain('intended-gen')
    })
  })
}
