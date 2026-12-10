import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { intent, expect } from 'intended'
import { transform } from '@intendedjs/codemod'
import { runEvents, tempProject } from '../../intended/test/helpers.ts'

// The titles Vitest 5.1 gives these tests, except that Intended adds [index] where two rows could share a title.
const source = `import { describe, test, expect } from 'vitest'
const Native = Error
describe.each([
  ['custom', class extends Error {}],
  ['native', Native],
])('%s errors', (_, Kind) => {
  test.each([1, 'two', {}, {}])('row %s is not an error', (value) => {
    expect(value).not.toBeInstanceOf(Kind)
  })
  test.each(['a', 'b'])('%s, %s', (v) => expect(typeof v).toBe('string'))
  test('a plain test', async () => {
    expect(new Kind('x')).toBeInstanceOf(Error)
  })
})
describe.each([{ n: 1 }, { n: 2 }])('n=$n', ({ n }) => {
  test('positive', () => expect(n).toBeGreaterThan(0))
})
`

intent('describe.each and non-table test.each become loops that run every row under the same titles', async (_, t) => {
  const { code, notes } = transform(source, 'loops.test.ts')
  // Two {} rows give the same title; the others are told apart by their values.
  expect(notes).toEqual([{ line: 7, info: true, message: 'test.each: rows could give the same title "row %s is not an error"; each title ends with [row index] because Intended ids come from titles and duplicates are an error' }])
  expect(code.split('\n').length).toBe(source.split('\n').length)
  expect(code.split('\n')[0]).toBe(`import { eachTitle } from 'intended/compat'; import { expect, feature, intent } from 'intended'`)
  const dir = tempProject(t)
  writeFileSync(join(dir, 'package.json'), '{"type":"module"}')
  writeFileSync(join(dir, 'loops.intent.ts'), code)
  const run = await runEvents(dir)
  expect(run.events.at(-1)).toMatchObject({ type: 'run:end', passed: 16, failed: 0 })
  const titles = run.events.filter((e) => e.type === 'intent:end').map((e) => (e as { id: string }).id.split('::')[1]).sort()
  expect(titles).toEqual([
    'custom errors > a plain test',
    'custom errors > a, undefined',
    'custom errors > b, undefined',
    'custom errors > row 1 is not an error [0]',
    'custom errors > row two is not an error [1]',
    'custom errors > row {} is not an error [2]',
    'custom errors > row {} is not an error [3]',
    'n=1 > positive',
    'n=2 > positive',
    'native errors > a plain test',
    'native errors > a, undefined',
    'native errors > b, undefined',
    'native errors > row 1 is not an error [0]',
    'native errors > row two is not an error [1]',
    'native errors > row {} is not an error [2]',
    'native errors > row {} is not an error [3]',
  ])
})
