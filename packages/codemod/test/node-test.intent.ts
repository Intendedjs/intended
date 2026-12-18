import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { intent, expect } from 'intended'
import { transform } from '@intendedjs/codemod'
import { runEvents, tempProject } from '../../intended/test/helpers.ts'

// node:test passes its test context first and `done` second; Intended passes (context, tools).
const source = `import { test, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

let seen = ''
function scratch(t, root) {
  const dir = mkdtempSync(join(root, 'scratch-'))
  t.after(() => writeFileSync(join(root, 'cleaned'), dir))
  return dir
}

beforeEach(t => { seen = t.name })

test('a helper registers cleanup through the context', t => {
  scratch(t, process.env.ROOT)
  assert.equal(seen, 'a helper registers cleanup through the context')
})

test('inline after, mock, name and signal', t => {
  const fn = t.mock.fn(() => 1)
  t.after(() => {})
  assert.equal(fn(), 1)
  assert.equal(fn.mock.calls.length, 1)
  assert.equal(t.name, 'inline after, mock, name and signal')
  assert.ok(t.signal instanceof AbortSignal)
})

test('done is the second parameter', (t, done) => {
  setTimeout(() => { assert.ok(t.signal); done() }, 5)
})
`

intent('node:test tests keep their context as Intended tools and run', async (_, t) => {
  const { code, notes } = transform(source, 'ctx.test.js')
  expect(notes).toEqual([])
  expect(code).toContain("const eachHooks1 = step('the beforeEach hooks', (_, t) => beforeEach1(undefined, t))")
  expect(code).toContain("const beforeEach1 = (_, t) => { seen = t.title }")
  expect(code).toContain(".then('a helper registers cleanup through the context', (_, t) => {")
  expect(code).toContain("t.cleanup(() => writeFileSync(join(root, 'cleaned'), dir))")
  expect(code).toContain('const fn = t.mock.fn(() => 1)')
  expect(code).toContain("assert.equal(t.title, 'inline after, mock, name and signal')")
  expect(code).not.toContain('t.after')
  const dir = tempProject(t)
  writeFileSync(join(dir, 'package.json'), '{"type":"module"}')
  writeFileSync(join(dir, 'ctx.intent.js'), code)
  const run = await runEvents(dir, [], { ROOT: dir })
  expect(run.events.at(-1)).toMatchObject({ type: 'run:end', passed: 3, failed: 0 })
  // The helper's cleanup ran, so its temporary directory was handed back.
  expect(existsSync(readFileSync(join(dir, 'cleaned'), 'utf8'))).toBe(true)
})

intent('node:test context members Intended lacks are reported, not silently converted', () => {
  const { code, notes } = transform(`import { test } from 'node:test'
import { external } from './external.js'
test('subtests', async t => {
  await t.test('child', t => t.after(() => {}))
  t.diagnostic('note')
})
test('two afters', t => {
  t.after(() => {})
  t.after(() => {})
})
test('escapes', t => { external(t) })
`, 'report.test.js')
  expect(notes.map((n) => n.message)).toEqual([
    expect.stringContaining('nested t.test() subtests'),
    expect.stringContaining('Intended has no diagnostics'),
    expect.stringContaining('runs t.after hooks in registration order'),
    expect.stringContaining("t is node:test's test context, but Intended passes its tools here"),
  ])
  // Each note points at its own line, not at the first `t` in the file.
  const lines = code.split('\n')
  expect(notes.map((n) => lines[n.line - 1]!.trim())).toEqual(["await t.test('child', t => t.after(() => {}))", "t.diagnostic('note')", 't.cleanup(() => {})', "intent('escapes', (_, t) => { external(t) })"])
})

intent('a Mocha done callback still becomes a promise', () => {
  const { code, notes } = transform("it('waits', done => { setTimeout(done, 1) })\n", 'wait.test.js')
  expect(notes).toEqual([])
  expect(code).toContain('new Promise((resolve, reject) => (done => {')
})

intent('a node:test test that only runs subtests becomes a feature of intents that run', async (_, t) => {
  const { code, notes } = transform(`import { test } from 'node:test'
import assert from 'node:assert/strict'
test('limits', async t => {
  for (const [name, value] of [['low', 1], ['high', 9]]) {
    await t.test(\`\${name} is positive\`, t => {
      t.after(() => {})
      assert.ok(value > 0)
    })
  }
  await t.test('nested', async t => {
    await t.test('inner', () => assert.ok(true))
  })
})
`, 'limits.test.js')
  expect(notes).toEqual([])
  expect(code).toContain("feature('limits', () => {")
  expect(code).toContain('intent(`${name} is positive`, (_, t) => {')
  expect(code).toContain("feature('nested', () => {")
  expect(code).not.toContain('t.test')
  const dir = tempProject(t)
  writeFileSync(join(dir, 'package.json'), '{"type":"module"}')
  writeFileSync(join(dir, 'limits.intent.js'), code)
  const run = await runEvents(dir)
  expect(run.events.at(-1)).toMatchObject({ type: 'run:end', passed: 3, failed: 0 })
})

intent('subtests stay a TODO when the parent also uses its context or the title reads it', () => {
  for (const body of ["t.after(() => {})\n  await t.test('child', () => {})", "await t.test(t.name, () => {})", "await t.test('child', () => t.diagnostic('x'))"]) {
    const { notes } = transform(`import { test } from 'node:test'\ntest('parent', async t => {\n  ${body}\n})\n`, 'mixed.test.js')
    expect(notes.some((n) => n.message.includes('nested t.test() subtests'))).toBe(true)
  }
})
