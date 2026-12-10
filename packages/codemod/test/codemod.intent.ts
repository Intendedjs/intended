import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { intent, expect } from 'intended'
import { transform, intentFileName } from '@intendedjs/codemod'
import { runEvents, tempProject } from '../../intended/test/helpers.ts'

const FIXTURE = fileURLToPath(new URL('./fixtures/cart.test.ts', import.meta.url))
const MOCHA_FIXTURE = fileURLToPath(new URL('./fixtures/mocha/cart.js', import.meta.url))
const CODEMOD_CLI = fileURLToPath(new URL('../src/cli.ts', import.meta.url))
const MODULES = fileURLToPath(new URL('../node_modules/', import.meta.url))
const link = (from: string, to: string) => symlinkSync(from, to, process.platform === 'win32' ? 'junction' : 'dir')

for (const extension of ['ts', 'mts', 'tsx']) {
  intent(`the CLI writes a config after converting ${extension}`, async (_, t) => {
    const dir = tempProject(t)
    writeFileSync(join(dir, `cart.test.${extension}`), readFileSync(FIXTURE, 'utf8'))
    const out = execFileSync(process.execPath, [CODEMOD_CLI, `cart.test.${extension}`], { cwd: dir, encoding: 'utf8' })
    // No package.json makes the project CommonJS, so the config is .mts: Node would warn about ESM in a .ts file.
    expect(readFileSync(join(dir, 'intended.config.mts'), 'utf8')).toBe("import { defineConfig } from 'intended'\n\nexport default defineConfig({ resolveExtensions: true })\n")
    expect(out).toContain('create  intended.config.mts (resolveExtensions: true)')
  })
}

intent('the CLI turns on transformTypes when the project uses parameter properties, so converted tests load', async (_, t) => {
  const dir = tempProject(t)
  writeFileSync(join(dir, 'package.json'), '{"type":"module"}')
  mkdirSync(join(dir, 'src'))
  writeFileSync(join(dir, 'src', 'box.ts'), 'export class Box { constructor(public value: number) {} }\n')
  writeFileSync(join(dir, 'src', 'types.d.ts'), 'declare enum Ambient { A }\n')
  writeFileSync(join(dir, 'box.test.ts'), "import { Box } from './src/box'\ntest('box', () => { expect(new Box(1).value).toBe(1) })\n")
  const out = execFileSync(process.execPath, [CODEMOD_CLI, 'box.test.ts'], { cwd: dir, encoding: 'utf8' })
  expect(out).toContain('create  intended.config.ts (resolveExtensions: true, transformTypes: true: src/box.ts uses enums or parameter properties)')
  expect(readFileSync(join(dir, 'intended.config.ts'), 'utf8')).toContain('defineConfig({ resolveExtensions: true, transformTypes: true })')
  const run = await runEvents(dir)
  expect(run.events.at(-1)).toMatchObject({ type: 'run:end', passed: 1, failed: 0 })
})

intent('the CLI copies tsconfig paths into alias, so aliased imports load', async (_, t) => {
  const dir = tempProject(t)
  writeFileSync(join(dir, 'package.json'), '{"type":"module"}')
  mkdirSync(join(dir, 'src', 'lib'), { recursive: true })
  writeFileSync(join(dir, 'src', 'lib', 'sum.ts'), 'export const sum = (a: number, b: number) => a + b\n')
  // Comments, extends, and paths relative to the config that declares them, as TypeScript reads it.
  writeFileSync(join(dir, 'tsconfig.base.json'), '{\n  // shared\n  "compilerOptions": { "paths": { "@lib/*": ["./src/lib/*"] } }\n}\n')
  writeFileSync(join(dir, 'tsconfig.json'), '{ "extends": "./tsconfig.base.json" }\n')
  writeFileSync(join(dir, 'sum.test.ts'), "import { sum } from '@lib/sum'\ntest('sum', () => { expect(sum(1, 2)).toBe(3) })\n")
  const out = execFileSync(process.execPath, [CODEMOD_CLI, 'sum.test.ts'], { cwd: dir, encoding: 'utf8' })
  expect(out).toContain("create  intended.config.ts (resolveExtensions: true, alias: { '@lib/*': './src/lib/*' }: alias from tsconfig paths)")
  const run = await runEvents(dir)
  expect(run.events.at(-1)).toMatchObject({ type: 'run:end', passed: 1, failed: 0 })
})

for (const extension of ['ts', 'mts', 'js', 'mjs']) {
  intent(`the CLI preserves an existing ${extension} config and reports the opt-in`, async (_, t) => {
    const dir = tempProject(t)
    const config = join(dir, `intended.config.${extension}`)
    const original = '// custom settings\nexport default { timeout: 1234 }\n'
    writeFileSync(config, original)
    writeFileSync(join(dir, 'cart.test.ts'), readFileSync(FIXTURE, 'utf8'))
    const out = execFileSync(process.execPath, [CODEMOD_CLI, 'cart.test.ts'], { cwd: dir, encoding: 'utf8' })
    expect(readFileSync(config, 'utf8')).toBe(original)
    expect(out).toContain(`  TODO  intended.config.${extension}: add resolveExtensions: true`)
    if (extension !== 'ts') expect(existsSync(join(dir, 'intended.config.ts'))).toBe(false)
  })
}

intent('the CLI dry run leaves TypeScript files and config untouched', async (_, t) => {
  const dir = tempProject(t)
  const source = readFileSync(FIXTURE, 'utf8')
  writeFileSync(join(dir, 'cart.test.ts'), source)
  execFileSync(process.execPath, [CODEMOD_CLI, 'cart.test.ts', '--dry-run'], { cwd: dir })
  expect(readFileSync(join(dir, 'cart.test.ts'), 'utf8')).toBe(source)
  expect(existsSync(join(dir, 'intended.config.ts'))).toBe(false)
})

intent('a Vitest suite converts to intents that run')
  .given('the cart suite', () => ({ source: readFileSync(FIXTURE, 'utf8') }))
  .when('transforming it', ({ source }) => ({ result: transform(source, 'cart.test.ts') }))
  .and('running the converted file', async ({ result }, t) => {
    const dir = tempProject(t)
    writeFileSync(join(dir, 'package.json'), '{"type":"module"}')
    writeFileSync(join(dir, 'cart.intent.ts'), result.code)
    return { run: await runEvents(dir) }
  })
  .then('the framework import is replaced', ({ result }) => {
    expect(result.code).not.toContain("from 'vitest'")
    expect(result.code.startsWith("import { expect, feature, intent, step } from 'intended'\n")).toBe(true)
  })
  .and('describe becomes feature and it/test become intent', ({ result }) => {
    expect(result.code).toContain("feature('cart', () => {")
    expect(result.code).toContain("feature('when empty', () => {")
  })
  .and('modifiers and timeouts are kept', ({ result }) => {
    expect(result.code).toContain("intent.skip('applies coupons')")
    expect(result.code).toContain("intent.todo('charges tax')")
    expect(result.code).toContain("intent('waits for async work', { timeout: 2000 })")
  })
  .and('beforeEach becomes a reusable step', ({ result }) => {
    expect(result.code).toContain("const eachHooks1 = step('the beforeEach hooks', () => beforeEach1())")
    expect(result.code).toContain("  intent('the total is zero')\n      .given(eachHooks1)\n      .then('the total is zero', () => {")
  })
  .and('each tables become intent.each, with titles and parameters translated', ({ result }) => {
    expect(result.code).toContain("intent.each([[1, 1]])('identity $value.0')")
    expect(result.code).toContain(".then('identity $value.0', ({ value: [a, b] }) => expect(a).toBe(b))")
    expect(result.code).toContain("])('$prices.length prices add up to $sum, $index')")
    expect(result.code).toContain("  intent.each([\n    { price: 2, count: 3, sum: 6 },\n    { price: 5, count: 0, sum: 0 },\n  ])('$count at $price costs $sum')")
  })
  .and('a table with a done callback is flagged, not silently dropped', ({ result }) => {
    expect(result.code).toContain('/* TODO(intended): it.each is not converted: the test takes a done callback: make it async.')
    // The note counts lines of the converted file, where it points at the commented-out table.
    expect(result.notes).toEqual([{ line: 54, message: 'it.each was not converted: the test takes a done callback: make it async' }])
    expect(result.code.split('\n')[53]).toBe("it.each([1, 2])('waits for %i', (n, done) => setTimeout(done, n))")
  })
  .and('the converted suite passes', ({ run }) => {
    expect(run.code).toBe(0)
    expect(run.events.at(-1)).toMatchObject({ type: 'run:end', passed: 8, skipped: 1, todo: 1 })
  })
  .and('IDs keep the describe nesting', ({ run }) =>
    expect(run.events.some((e) => e.type === 'intent:end' && e.id === 'cart.intent.ts::cart > when empty > the total is zero')).toBe(true),
  )

intent('test and spec files are renamed to intent files', () => {
  expect(intentFileName('src/a.test.ts')).toBe('src/a.intent.ts')
  expect(intentFileName('b.spec.mjs')).toBe('b.intent.mjs')
  expect(intentFileName('test/c.js')).toBe('test/c.intent.js')
  expect(intentFileName('d.intent.ts')).toBe('d.intent.ts')
})

intent('files without suites are left alone', () => {
  const source = "export const x = 1\n"
  expect(transform(source)).toEqual({ code: source, notes: [], changed: false })
})

intent('Jest globals without imports get an import added', () => {
  const { code } = transform("it('works', () => {\n  expect(1).toBe(1)\n})\n")
  expect(code).toBe("import { expect, intent } from 'intended'\nit('works', () => {\n  expect(1).toBe(1)\n})\n".replace("it('works'", "intent('works'"))
})

intent('a Mocha suite behaves the same before and after conversion')
  .given('a CommonJS project using Mocha and Chai', (_, t) => {
    const dir = tempProject(t)
    writeFileSync(join(dir, 'package.json'), '{}')
    link(join(MODULES, 'chai'), join(dir, 'node_modules/chai'))
    mkdirSync(join(dir, 'test'))
    writeFileSync(join(dir, 'test/cart.js'), readFileSync(MOCHA_FIXTURE, 'utf8'))
    return { dir }
  })
  .and('its results under Mocha', ({ dir }) => {
    const out = execFileSync(process.execPath, [join(MODULES, 'mocha/bin/mocha.js'), 'test/cart.js', '--reporter', 'json'], { cwd: dir, encoding: 'utf8' })
    return { mocha: (JSON.parse(out) as { stats: { passes: number; pending: number; failures: number } }).stats }
  })
  .when('converting it and running it under Intended', async ({ dir }) => {
    const result = transform(readFileSync(join(dir, 'test/cart.js'), 'utf8'), 'test/cart.js')
    writeFileSync(join(dir, 'test/cart.intent.js'), result.code)
    writeFileSync(join(dir, 'test/cart.js'), '')
    return { result, run: await runEvents(dir) }
  })
  .then('Mocha passed 8 and left 4 pending', ({ mocha }) => expect(mocha).toMatchObject({ passes: 8, pending: 4, failures: 0 }))
  .and('Intended passes the same 8, skips 3 and lists 1 todo', ({ run }) =>
    expect(run.events.at(-1)).toMatchObject({ type: 'run:end', passed: 8, failed: 0, skipped: 3, todo: 1 }),
  )
  .and('nothing needed a manual change', ({ result }) => expect(result.notes).toEqual([]))
  .and('CommonJS stays CommonJS', ({ result }) =>
    expect(result.code).toContain("const { expect } = require('chai')\nconst { defineEnvironment, feature, intent, step } = require('intended')"),
  )
  .and('this.timeout became options, inherited from the suite', ({ result }) => {
    expect(result.code).toContain("intent('sums prices', { timeout: 4000 })")
    expect(result.code).toContain("intent('allows a slow check', { timeout: 9000 })")
    expect(result.code).not.toMatch(/this\.(timeout|slow)/)
  })
  .and("Mocha's shared this becomes a per-suite object that nested suites inherit", ({ result }) => {
    expect(result.code).toContain('const mochaThis1 = {}')
    expect(result.code).toContain('const mochaThis2 = Object.create(mochaThis1)')
    expect(result.code).toContain("    this.user = { name: 'ada' }\n    items = [1, 2]\n    calls.push('outer beforeEach')\n  }.bind(mochaThis1)")
    expect(result.code).toContain("expect(this.user.name).to.equal('ada')\n    }.bind(mochaThis1))")
  })
  .and('a skipped suite skips its intents', ({ result }) => expect(result.code).toContain("intent.skip('redeems a card'"))

intent('Mocha this.skip and this.retries use intent tools; this.currentTest stays a note')
  .when('converting tests that use them', () =>
    transform(
      [
        "it('a', function () { if (process.env.CI) this.skip() })",
        "it('b', function () { this.retries(2) })",
        "it('c', function () { console.log(this.currentTest.title) })",
      ].join('\n'),
      'x.js',
    ),
  )
  .then('skip uses tools', ({ code }) => expect(code).toContain('if (process.env.CI) t.skip()'))
  .and('only the unsupported runtime object is a note', ({ notes }) =>
    expect(notes.map((n) => n.message.split(' ')[0])).toEqual(['this.currentTest']),
  )

intent('a failing Chai assertion shows expected, actual and a diff')
  .given('a converted test whose deep equality fails', (_, t) => {
    const dir = tempProject(t)
    writeFileSync(join(dir, 'package.json'), '{}')
    link(join(MODULES, 'chai'), join(dir, 'node_modules/chai'))
    const { code } = transform("const { expect } = require('chai')\nit('totals', () => expect({ total: 3, items: 2 }).to.deep.equal({ total: 4, items: 2 }))\n", 'a.js')
    writeFileSync(join(dir, 'a.intent.js'), code)
    return { dir }
  })
  .when('running it', async ({ dir }) => ({ run: await runEvents(dir) }))
  .then('the error carries both values and a diff', ({ run }) => {
    const end = run.events.find((e) => e.type === 'intent:end')
    expect(end).toMatchObject({ status: 'failed', error: { expected: '{ total: 4, items: 2 }', actual: '{ total: 3, items: 2 }' } })
    expect((end as { error: { diff: string } }).error.diff).toContain('-   total: 4')
  })

intent('shared this in TypeScript gets a this parameter so it typechecks')
  .when('converting a TypeScript test that uses this', () =>
    transform("it('a', function () { this.n = 1 })\nit('b', function (done) { this.n++; done() })\n", 'a.spec.ts'),
  )
  .then('plain tests are bound', ({ code }) => expect(code).toContain("intent('a', function (this: any) { this.n = 1 }.bind(mochaThis1))"))
  .and('done tests are called with it', ({ code }) =>
    expect(code).toContain('(function (this: any, done) { this.n++; done() }).call(mochaThis1, (err?: unknown) =>'),
  )

intent('suites with repeated or unusual titles keep their own before hooks')
  .given('two sibling suites with the same title, and one whose title ends in a backslash', () => ({
    source: `import assert from 'node:assert'
describe('paths C:\\\\', () => {
  let n = 0
  before(() => { n = 1 })
  it('works', () => assert.equal(n, 1))
})
describe('cart', () => {
  let a = 0
  before(() => { a = 1 })
  it('first', () => assert.equal(a, 1))
})
describe('cart', () => {
  let b = 0
  before(() => { b = 2 })
  it('second', () => assert.equal(b, 2))
})
`,
  }))
  .when('converting and running it', async ({ source }, t) => {
    const dir = tempProject(t)
    writeFileSync(join(dir, 'package.json'), '{"type":"module"}')
    writeFileSync(join(dir, 'suites.intent.js'), transform(source, 'suites.js').code)
    return { run: await runEvents(dir) }
  })
  .then('the file loads and every suite ran its own hook', ({ run }) => expect(run.events.at(-1)).toMatchObject({ type: 'run:end', passed: 3, failed: 0 }))

intent('the CLI expands quoted globs and never overwrites an existing intent file')
  .given('a project with a test whose .intent.js name is already taken', (_, t) => {
    const dir = tempProject(t)
    mkdirSync(join(dir, 'test'))
    writeFileSync(join(dir, 'test/a.js'), "it('a', () => {})\n")
    writeFileSync(join(dir, 'test/b.js'), "it('b', () => {})\n")
    writeFileSync(join(dir, 'test/b.intent.js'), '// hand-written\n')
    return { dir }
  })
  .when('running the codemod on a quoted glob', ({ dir }) => {
    try {
      return { out: execFileSync(process.execPath, [CODEMOD_CLI, 'test/*.js'], { cwd: dir, encoding: 'utf8', stdio: 'pipe' }), code: 0 }
    } catch (e) {
      const err = e as { stdout: string; stderr: string; status: number }
      return { out: err.stdout + err.stderr, code: err.status }
    }
  })
  .then('the free name is converted', ({ dir, out }) => {
    expect(out).toContain('convert test/a.js → test/a.intent.js')
    expect(readFileSync(join(dir, 'test/a.intent.js'), 'utf8')).toContain("intent('a'")
  })
  .and('the taken name is reported, not overwritten', ({ dir, out, code }) => {
    expect(out).toContain('error   test/b.js: test/b.intent.js already exists; not overwriting it')
    expect(readFileSync(join(dir, 'test/b.intent.js'), 'utf8')).toBe('// hand-written\n')
    expect(code).toBe(1)
  })

intent('single-line Jest and Vitest inline snapshots are rewritten to Intended format and pass', async (_, t) => {
  const source = [
    "import { test, expect } from 'vitest'",
    "const boom = (): never => { throw new TypeError(\"can't parse: a`b\") }",
    "test('snapshots', () => {",
    "  expect('<b>\"hi\"</b>').toMatchInlineSnapshot(`\"<b>\"hi\"</b>\"`)",
    "  expect(boom).toThrowErrorMatchingInlineSnapshot(`[TypeError: can't parse: a\\`b]`)",
    "  expect(boom).toThrowErrorMatchingInlineSnapshot('\"can\\'t parse: a`b\"')",
    "  expect({ a: 1 }).toMatchInlineSnapshot(`",
    "    {",
    "      \"a\": 1,",
    "    }",
    "  `)",
    "})",
    '',
  ].join('\n')
  const { code, notes } = transform(source, 'snap.test.ts')
  expect(code).toContain("toMatchInlineSnapshot(`<b>\"hi\"</b>`)")
  expect(code).toContain("toThrowErrorMatchingInlineSnapshot(`can't parse: a\\`b`)")
  expect(code).toContain("toThrowErrorMatchingInlineSnapshot('can\\'t parse: a`b')")
  expect(notes).toEqual([{ line: 7, message: expect.stringContaining('run intended -u once') }])
  const dir = tempProject(t)
  writeFileSync(join(dir, 'package.json'), '{"type":"module"}')
  // The object snapshot is the one left for `intended -u`; the rest must pass unchanged.
  writeFileSync(join(dir, 'snap.intent.ts'), code.replace(/expect\(\{ a: 1 \}\)[\s\S]*?`\)\n/, ''))
  const run = await runEvents(dir)
  expect(run.events.at(-1)).toMatchObject({ type: 'run:end', passed: 1, failed: 0 })
})

intent('empty and repeated test titles get unique names so the converted file loads', async (_, t) => {
  const source = "import { describe, test, expect } from 'vitest'\ndescribe('shift', () => {\n  test('keeps', () => expect(1).toBe(1))\n  test('keeps', () => expect(2).toBe(2))\n  test('', () => expect(3).toBe(3))\n  test.todo('')\n})\ntest('keeps', () => expect(4).toBe(4))\n"
  const { code, notes } = transform(source, 'titles.test.ts')
  expect(code).toContain("intent('keeps (2)'")
  expect(code).toContain("intent('untitled'")
  expect(code).toContain("intent.todo('untitled (2)')")
  expect(notes.map((n) => n.line)).toEqual([4, 5, 6])
  expect(notes.every((n) => n.info)).toBe(true)
  const dir = tempProject(t)
  writeFileSync(join(dir, 'package.json'), '{"type":"module"}')
  writeFileSync(join(dir, 'titles.intent.ts'), code)
  const run = await runEvents(dir)
  expect(run.events.at(-1)).toMatchObject({ type: 'run:end', passed: 4, failed: 0 })
})

intent("Vitest's Chai assert becomes node:assert, and methods that differ are TODOs", async (_, t) => {
  const source = "test('asserts', () => {\n  assert(1)\n  assert.deepEqual([{ a: 1 }], [{ a: 1 }])\n  assert.equal('1', 1)\n  assert.isTrue(true)\n})\n"
  const { code, notes } = transform(source, 'chai.test.ts')
  expect(code).toContain("import assert from 'node:assert'")
  expect(code).toContain('assert.deepStrictEqual([{ a: 1 }], [{ a: 1 }])')
  expect(notes).toEqual([{ line: 7, message: expect.stringContaining('assert.isTrue') }])
  expect(code.split('\n')[6]!.trim()).toBe('assert.isTrue(true)')
  const dir = tempProject(t)
  writeFileSync(join(dir, 'package.json'), '{"type":"module"}')
  writeFileSync(join(dir, 'chai.intent.ts'), code.replace(/^.*isTrue.*\n/m, ''))
  const run = await runEvents(dir)
  expect(run.events.at(-1)).toMatchObject({ type: 'run:end', passed: 1, failed: 0 })
  // A file's own assert (node:assert, chai, a helper) is not Vitest's.
  expect(transform("import assert from 'node:assert'\ntest('own', () => assert.deepEqual(1, 1))\n", 'own.test.ts').code).toContain('assert.deepEqual(1, 1)')
})
