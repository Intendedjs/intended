import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { intent, expect } from 'intended'
import { cli, tempProject } from './helpers.ts'

// `npm init -y` (npm 12) writes "type": "commonjs". TypeScript files with import/export must still load, as ESM.
for (const pool of ['threads', 'processes']) {
  intent(`a new npm project with "type": "commonjs" runs what intended init writes (${pool})`, async (_, t) => {
    const dir = tempProject(t)
    writeFileSync(join(dir, 'package.json'), '{"name":"fresh","version":"1.0.0","main":"index.js","type":"commonjs"}')
    expect((await cli(dir, ['init'])).code).toBe(0)
    const run = await cli(dir, ['--pool', pool])
    expect(run.stdout + run.stderr).not.toContain('Cannot use import statement')
    expect(run.code).toBe(0)
    expect(run.stdout).toMatch(/✓ \d+ passed/)
  })

  intent(`under "type": "commonjs", ESM and CommonJS TypeScript files each load in their own format (${pool})`, async (_, t) => {
    const dir = tempProject(t)
    writeFileSync(join(dir, 'package.json'), '{"type":"commonjs"}')
    mkdirSync(join(dir, 'src'))
    writeFileSync(join(dir, 'src/esm.ts'), 'export const format: string = typeof module === "undefined" ? "esm" : "cjs"\n')
    writeFileSync(join(dir, 'src/cjs.ts'), 'const value: number = 1\nmodule.exports = { format: typeof module === "undefined" ? "esm" : "cjs", value }\n')
    writeFileSync(join(dir, 'src/requires-esm.ts'), 'const { format } = require("./esm.ts")\nmodule.exports = { viaRequire: format }\n')
    writeFileSync(join(dir, 'src/db.ts'), 'export const save = (): string => "real"\n')
    writeFileSync(join(dir, 'src/checkout.ts'), 'import { save } from "./db.ts"\nexport const checkout = (): string => save()\n')
    writeFileSync(join(dir, 'esm.intent.ts'), `import { intent, expect, mockImport } from 'intended'
import { format } from './src/esm.ts'
import cjs from './src/cjs.ts'
import { viaRequire } from './src/requires-esm.ts'
intent('an ESM intent imports both formats', () => {
  expect(format).toBe('esm')
  expect(cjs).toEqual({ format: 'cjs', value: 1 })
  expect(viaRequire).toBe('esm')
})
intent('mockImport works on ESM source', async () => {
  const { checkout } = await mockImport<typeof import('./src/checkout.ts')>('./src/checkout.ts', { './src/db.ts': { save: () => 'mocked' } })
  expect(checkout()).toBe('mocked')
})
`)
    writeFileSync(join(dir, 'cjs.intent.ts'), `const { intent, expect } = require('intended')
const cjs = require('./src/cjs.ts')
intent('a CommonJS intent still loads as CommonJS', () => {
  expect(typeof module).toBe('object')
  expect(cjs.format).toBe('cjs')
})
`)
    const run = await cli(dir, ['--pool', pool])
    expect(run.stdout + run.stderr).not.toContain('Error')
    expect(run.code).toBe(0)
    expect(run.stdout).toMatch(/✓ 3 passed \(3\)/)
  })
}
