import { execFileSync } from 'node:child_process'
import { symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { intent, expect } from 'intended'
import { transform } from '@intendedjs/codemod'
import { cli, runEvents, tempProject } from '../../intended/test/helpers.ts'

const source = (kind: string) => [
  kind === 'vi' ? "import { describe, test, expect } from 'vitest'" : '',
  'const trace = []',
  'const bodyTrace = []',
  "const rows = () => { trace.push('rows'); return [[1], [2]] }",
  "const title = () => { trace.push('title'); return 'value %s #%#' }",
  'describe.each(rows())(title(), n => {',
  "  bodyTrace.push('suite' + n)",
  "  test('positive', () => expect(n).toBeGreaterThan(0))",
  '})',
  "const cell = value => { trace.push('cell' + value); return value }",
  "const tagTitle = () => { trace.push('tag-title'); return 'tag $label #$#' }",
  'describe.each`',
  ' label | count',
  " ${cell('alpha')} | ${cell(1)}",
  " ${cell('beta')} | ${cell(2)}",
  '`(tagTitle(), ({ label, count }) => {',
  "  bodyTrace.push('tag' + label)",
  "  test('object row', () => { expect(label.length).toBeGreaterThan(0); expect(count).toBeGreaterThan(0) })",
  '})',
  "describe.each([[3], [4]])('outer %s #%#', args => {",
  '  describe.each`',
  '   label | count',
  "   ${'a'} | ${1}",
  "   ${'b'} | ${2}",
  "  `('inner $label #$#', ({ label, count }) => {",
  "    test('nested row', () => { expect(args).toBeGreaterThan(2); expect(count).toBeGreaterThan(0); expect(label.length).toBe(1) })",
  '  })',
  '})',
  "test('evaluation order', () => { expect(trace).toEqual(['rows', 'title', 'cellalpha', 'cell1', 'cellbeta', 'cell2', 'tag-title']); expect(bodyTrace).toEqual(['suite1', 'suite2', 'tagalpha', 'tagbeta']) })",
].join('\n')

for (const kind of ['vi', 'jest']) {
  for (const pool of ['threads', 'processes']) {
    intent(`${kind} tagged suite tables and dynamic titles preserve evaluation order (${pool})`, async (_, t) => {
      const dir = tempProject(t)
      writeFileSync(join(dir, 'package.json'), '{"type":"module"}')
      const input = source(kind)
      if (pool === 'threads') {
        if (kind === 'vi') {
          const vitest = fileURLToPath(new URL('../../../node_modules/vitest', import.meta.url))
          symlinkSync(vitest, join(dir, 'node_modules/vitest'), process.platform === 'win32' ? 'junction' : 'dir')
          writeFileSync(join(dir, 'original.test.js'), input)
          expect(execFileSync(process.execPath, [join(vitest, 'vitest.mjs'), 'run', '--maxWorkers', '1'], { cwd: dir, encoding: 'utf8' })).toContain('9 passed')
        } else {
          const jest = fileURLToPath(new URL('../../../node_modules/jest/bin/jest.js', import.meta.url))
          writeFileSync(join(dir, 'original.test.cjs'), input)
          const original = JSON.parse(execFileSync(process.execPath, [jest, '--runInBand', '--config', '{"testRegex":"original.test.cjs$"}', '--json'], { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }))
          expect(original.numPassedTests).toBe(9)
        }
      }
      const { code, notes } = transform(input, 'tables.test.js')
      expect(notes.filter((n) => !n.info || !n.message.includes('[row index]'))).toEqual([])
      writeFileSync(join(dir, 'tables.intent.js'), code)
      const result = await runEvents(dir, ['--pool', pool])
      expect(result.events.filter(e => e.type === 'run:error')).toEqual([])
      expect(result.events.at(-1)).toMatchObject({ passed: 9, failed: 0 })
    })
  }
}

for (const extension of ['ts', 'cjs']) {
  intent(`suite tables preserve defaults, rest parameters and names in ${extension}`, async (_, t) => {
    const dir = tempProject(t)
    writeFileSync(join(dir, 'package.json'), '{"type":"module"}')
    writeFileSync(join(dir, 'intended.config.ts'), `export default { include: ['**/*.intent.${extension}'] }`)
    const number = extension === 'ts' ? ': number' : ''
    const source = `${extension === 'ts' ? "import { describe, test, expect } from 'vitest'" : "const { describe, test, expect } = require('vitest')"}
const row = 'existing row'
const index = 'existing index'
const tableRows = 'existing rows'
const tableTitle = 'existing title'
const title = ['row', '$n'].join(' ')
describe.each([{ n: 1 }, { n: 2 }])(title, ({ n }${extension === 'ts' ? ': { n: number }' : ''}) => {
  test('object', () => expect(n).toBeGreaterThan(0))
})
describe.each([[undefined, 2], [3, undefined]])('defaults #%#', (arg${number} = 1, args${number} = 4) => {
  test('default values', () => expect([3, 7]).toContain(arg + args))
})
describe.each([[1, 2, 3]])('rest', (arg${number}, ...args${extension === 'ts' ? ': number[]' : ''}) => {
  test('rest values', () => expect([arg, ...args]).toEqual([1, 2, 3]))
})
let empty = 0
describe.each([])((() => { empty++; return 'never' })(), () => { throw new Error('empty table body ran') })
let options = 0
describe.each([[1], [2]])('options #%#', n => {
  test('option row', () => expect(n).toBeGreaterThan(0))
}, (() => { options++; return undefined })())
test.each([1, {}])('fallback timeout %s', value => expect(value).toBeTruthy(), 1234)
test('captures and names', () => {
  expect(empty).toBe(1)
  expect(options).toBe(1)
  expect([row, index, tableRows, tableTitle]).toEqual(['existing row', 'existing index', 'existing rows', 'existing title'])
})`
    const { code, notes } = transform(source, `forms.test.${extension}`)
    expect(notes.filter((n) => !n.info || !n.message.includes('[row index]'))).toEqual([])
    writeFileSync(join(dir, `forms.intent.${extension}`), code)
    const result = await runEvents(dir)
    expect(result.events.filter(e => e.type === 'run:error')).toEqual([])
    expect(result.events.at(-1)).toMatchObject({ passed: 10, failed: 0 })
    const features = result.events.flatMap(e => e.type === 'intent:end' ? [e.id.split('::')[1]] : [])
    expect(features).toContain('row 1 [0] > object')
    expect(features).toContain('row 2 [1] > object')
    const listed = JSON.parse((await cli(dir, ['list', '--json'])).stdout)
    expect(listed.intents.filter((entry: { title: string }) => entry.title.startsWith('fallback timeout')).map((entry: { timeout?: number }) => entry.timeout)).toEqual([1234, 1234])
  })
}

intent('tagged table fields stay own properties and printf text stays literal', async (_, t) => {
  const source = [
    "import { describe, test, expect } from 'vitest'",
    'describe.each`',
    ' __proto__ | label',
    " ${'safe'} | ${'one'}",
    " ${'safe'} | ${'two'}",
    "`('tag $label %s $USD', value => {",
    " test('own field', () => { expect(Object.hasOwn(value, '__proto__')).toBe(true); expect(value.__proto__).toBe('safe'); expect(Object.getPrototypeOf(value)).toBe(Object.prototype) })",
    '})',
    "const title = 'money $USD #%#'",
    "describe.each([[1], [2]])(title, n => { test('literal dollars', () => expect(n).toBeGreaterThan(0)) })",
    'describe.each`n',
    '${1}',
    '${1.0}',
    "`('$n', ({ n }) => { test('same number', () => expect(n).toBe(1)) })",
    "describe.each([[1.1], [1.2]])('integer %i', n => { test('rounded', () => expect(n).toBeGreaterThan(1)) })",
  ].join('\n')
  const { code, notes } = transform(source, 'fields.test.ts')
  expect(notes.filter((n) => !n.info || !n.message.includes('[row index]'))).toEqual([])
  const dir = tempProject(t)
  writeFileSync(join(dir, 'package.json'), '{"type":"module"}')
  writeFileSync(join(dir, 'fields.intent.ts'), code)
  const result = await runEvents(dir)
  expect(result.events.filter(e => e.type === 'run:error')).toEqual([])
  expect(result.events.at(-1)).toMatchObject({ passed: 8, failed: 0 })
  expect(result.events.filter(e => e.type === 'intent:end').map(e => e.id.split('::')[1])).toEqual([
    'tag one %s $USD [0] > own field', 'tag two %s $USD [1] > own field', 'money $USD #0 > literal dollars', 'money $USD #1 > literal dollars',
    '1 [0] > same number', '1 [1] > same number', 'integer 1 [0] > rounded', 'integer 1 [1] > rounded',
  ])
})

intent('ambiguous or unreadable tagged tables remain TODOs', async (_, t) => {
  for (const body of [
    "describe.each`a | a\n${1} | ${2}`('duplicate', ({ a }) => { test('x', () => {}) })",
    "describe.each`a | b\n${1}`('missing cell', row => { test('x', () => {}) })",
    "describe.each`not a key\n${1}`('header', row => { test('x', () => {}) })",
    "describe.each`a\n${1}`('callback', callback)",
  ]) {
    const { code, notes } = transform(`import { describe, test } from 'vitest'\n${body}\ntest('regular', () => {})`, 'manual.test.ts')
    expect(notes.length).toBeGreaterThan(0)
    const dir = tempProject(t)
    writeFileSync(join(dir, 'package.json'), '{"type":"module"}')
    writeFileSync(join(dir, 'manual.intent.ts'), code)
    expect((await runEvents(dir)).events.at(-1)).toMatchObject({ passed: 1, failed: 0 })
  }
})

intent('tagged and dynamic suite tables preserve skip and only modifiers', async (_, t) => {
  for (const mode of ['skip', 'only']) {
    const dir = tempProject(t)
    writeFileSync(join(dir, 'package.json'), '{"type":"module"}')
    const source = mode === 'skip' ? [
      "import { describe, test } from 'vitest'",
      'describe.skip.each`',
      ' label',
      " ${'one'}",
      " ${'two'}",
      "`('$label', row => { test('skipped', () => { throw new Error('ran skipped body') }) })",
    ].join('\n') : "import { describe, test, expect } from 'vitest'\nconst title = 'only %s #%#'\ndescribe.only.each([[1], [2]])(title, n => { test('selected', () => expect(n).toBeGreaterThan(0)) })\ntest('unselected', () => { throw new Error('ran unselected body') })"
    const { code, notes } = transform(source, 'modifiers.test.ts')
    expect(notes.filter((n) => !n.info || !n.message.includes('[row index]'))).toEqual([])
    writeFileSync(join(dir, 'modifiers.intent.ts'), code)
    const result = await runEvents(dir)
    expect(result.events.at(-1)).toMatchObject(mode === 'skip' ? { skipped: 2, failed: 0 } : { passed: 2, failed: 0 })
  }
})

intent('a loop title no iteration can change is numbered with a note, and assertions stay', async (_, t) => {
  const { code, notes } = transform(`import { test, expect } from 'vitest'
const loopTitle = 'occupied'
function register() {
  for (const value of [1, 1]) {
    test('same value', () => expect({ value }).to.deep.equal({ value: 1 }))
  }
}
register()
register()
`, 'loops.test.ts')
  expect(notes).toEqual([{ line: 6, info: true, message: "test title 'same value' is the same in every iteration of its loop; numbered (1), (2)... because Intended ids come from titles" }])
  expect(code).toContain("intent(('same value') + ' (' + ++loopTitle1 + ')'")
  const dir = tempProject(t)
  writeFileSync(join(dir, 'package.json'), '{"type":"module"}')
  writeFileSync(join(dir, 'loops.intent.ts'), code)
  const run = await runEvents(dir)
  expect(run.events.at(-1)).toMatchObject({ type: 'run:end', passed: 4, failed: 0 })
  expect(run.events.filter(e => e.type === 'intent:end').map(e => (e as { title: string }).title)).toEqual(['same value (1)', 'same value (2)', 'same value (3)', 'same value (4)'])
  // Equality remains an assertion, including its failure path.
  writeFileSync(join(dir, 'loops.intent.ts'), code.replace('{ value: 1 }', '{ value: 2 }'))
  expect((await runEvents(dir)).events.at(-1)).toMatchObject({ passed: 0, failed: 4 })
})

intent('a loop title made from the loop value stays as written; if it repeats, the load error says how to fix it', async (_, t) => {
  const { code, notes } = transform(`import { test, expect } from 'vitest'
const values = [null, {}]
values.forEach(value => {
  test('type ' + typeof value, () => expect(typeof value).to.equal('object'))
})
`, 'loops.test.ts')
  expect(notes).toEqual([])
  expect(code).toContain("intent('type ' + typeof value,")
  const dir = tempProject(t)
  writeFileSync(join(dir, 'package.json'), '{"type":"module"}')
  writeFileSync(join(dir, 'loops.intent.ts'), code)
  const run = await runEvents(dir)
  expect(run.events).toContainEqual(expect.objectContaining({ type: 'run:error', message: expect.stringContaining('for intents made in a loop, put something unique in the title') }))
})

intent('Vitest Chai equality keeps strict equality for signed zero and NaN', async (_, t) => {
  const dir = tempProject(t)
  writeFileSync(join(dir, 'package.json'), '{"type":"module"}')
  const { code } = transform("import { test, expect } from 'vitest'\ntest('zero', () => expect(-0).to.equal(0))\ntest('nan', () => expect(NaN).to.equal(NaN))", 'equal.test.ts')
  writeFileSync(join(dir, 'equal.intent.ts'), code)
  expect((await runEvents(dir)).events.at(-1)).toMatchObject({ passed: 1, failed: 1 })
})
