import { execFileSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { intent, expect } from 'intended'
import { transform } from '@intendedjs/codemod'
import { runEvents, tempProject } from '../../intended/test/helpers.ts'

const source = `import assert from 'node:assert/strict'
let inherited = 0
let dynamic = 0
let cleaned = 0
describe('control', function () {
  this.retries(1)
  it('skips synchronously', function () { this.skip(); assert.fail('after skip') })
  it('skips asynchronously', async function () { await Promise.resolve(); this.skip() })
  it('inherits retries', function () { if (++inherited === 1) assert.fail('retry'); assert.equal(inherited, 2) })
  it('changes retries during the test', function () {
    this.retries(2)
    assert.equal(this.retries(), 2)
    if (++dynamic < 3) assert.fail('retry dynamically')
  })
  describe('hook skip', function () {
    beforeEach(function () { this.skip(); assert.fail('after hook skip') })
    afterEach(function () { cleaned++ })
    it('one', function () { assert.fail('body ran') })
    it('two', function (done) { assert.fail('callback body ran'); done() })
  })
  describe('check cleanup', function () {
    it('afterEach runs for skipped beforeEach', function () { assert.equal(cleaned, 2) })
  })
})`

for (const pool of ['threads', 'processes']) {
  intent(`Mocha skip and retry behavior survives conversion (${pool})`, async (_, t) => {
    const dir = tempProject(t)
    writeFileSync(join(dir, 'package.json'), '{"type":"module"}')
    if (pool === 'threads') {
      writeFileSync(join(dir, 'original.test.js'), source)
      const mocha = fileURLToPath(new URL('../../../node_modules/mocha/bin/mocha.js', import.meta.url))
      const original = JSON.parse(execFileSync(process.execPath, [mocha, 'original.test.js', '--reporter', 'json'], { cwd: dir, encoding: 'utf8' }))
      expect(original.stats).toMatchObject({ passes: 3, pending: 4, failures: 0 })
    }
    const { code, notes } = transform(source, 'control.test.js')
    expect(notes).toEqual([])
    writeFileSync(join(dir, 'control.intent.js'), code)
    const result = await runEvents(dir, ['--pool', pool, '--workers', '1'])
    expect(result.events.filter(e => e.type === 'run:error')).toEqual([])
    expect(result.events.at(-1)).toMatchObject({ passed: 1, skipped: 4, flaky: 2, failed: 0 })
  })
}

for (const extension of ['ts', 'cjs']) {
  intent(`Mocha suite retry order, callbacks and this bindings survive ${extension} conversion`, async (_, t) => {
    const dir = tempProject(t)
    writeFileSync(join(dir, 'package.json'), '{"type":"module"}')
    writeFileSync(join(dir, 'intended.config.ts'), `export default { include: ['**/*.intent.${extension}'] }`)
    const source = `${extension === 'cjs' ? "const assert = require('node:assert/strict')" : "import assert from 'node:assert/strict'"}
const mochaRetries1 = 'existing budget name'
const t = 'existing tools name'
let evaluations = 0
let attempts = 0
describe('ordered budgets', function () {
  it('before setter', function () { assert.equal(this.retries(), 0) })
  this.retries(++evaluations)
  it('after setter', function () {
    assert.equal(this.retries(), 1)
    assert.equal(evaluations, 1)
    if (++attempts === 1) assert.fail('retry once')
  })
  if (process.platform) this.retries(2)
  describe('nested', function () {
    it('inherits latest budget', function () { assert.equal(this.retries(), 2) })
  })
  it('callback skip', function (done) { this.skip(); done(new Error('after skip')) })
  it('shared this and names', function () {
    this.value = 'shared'
    this.retries(0)
    assert.equal(this.value, 'shared')
    assert.equal(t, 'existing tools name')
    assert.equal(mochaRetries1, 'existing budget name')
  })
})`
    const originalName = `original.test.${extension}`
    writeFileSync(join(dir, originalName), source)
    const mocha = fileURLToPath(new URL('../../../node_modules/mocha/bin/mocha.js', import.meta.url))
    const original = JSON.parse(execFileSync(process.execPath, [mocha, originalName, '--reporter', 'json', '--retries', '0'], { cwd: dir, encoding: 'utf8' }))
    expect(original.stats).toMatchObject({ passes: 4, pending: 1, failures: 0 })
    const { code, notes } = transform(source, originalName)
    expect(notes).toEqual([])
    writeFileSync(join(dir, `converted.intent.${extension}`), code)
    for (const pool of ['threads', 'processes']) {
      const run = await runEvents(dir, ['--pool', pool, '--workers', '1'])
      expect(run.events.filter(e => e.type === 'run:error')).toEqual([])
      expect(run.events.at(-1)).toMatchObject({ passed: 3, flaky: 1, skipped: 1, failed: 0 })
    }
  })
}

intent('unsupported Mocha hook and suite control forms remain inert TODOs', async (_, t) => {
  for (const setup of [
    'before(function () { this.skip() })',
    'afterEach(function () { this.skip() })',
    'beforeEach(function () { this.retries(2) })',
    'it("arrow", () => { this.skip() })',
    'it("chain", function () { this.retries(2).timeout(100) })',
    'describe("getter", function () { const budget = this.retries() })',
    'describe("chain", function () { this.retries(2).timeout(100) })',
  ]) {
    const { code, notes } = transform(`${setup}\nit('regular', function () {})`, 'manual.test.js')
    expect(notes.length).toBeGreaterThan(0)
    const dir = tempProject(t)
    writeFileSync(join(dir, 'package.json'), '{"type":"module"}')
    writeFileSync(join(dir, 'manual.intent.js'), code)
    const result = await runEvents(dir)
    expect(result.events.filter(e => e.type === 'run:error')).toEqual([])
    expect(result.events.at(-1)).toMatchObject({ failed: 0 })
  }
})
