import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { intent, feature, expect, type RunEvent } from 'intended'
import { readInline, renderInline, rewriteInline } from '../src/snapshots.ts'
import { aProject, cli, runEvents } from './helpers.ts'

const source = (dir: string, file = 'receipt.intent.ts') => readFileSync(join(dir, file), 'utf8')
const end = (events: RunEvent[]) => events.at(-1) as Extract<RunEvent, { type: 'run:end' }>
const loadErrors = (events: RunEvent[]) => events.flatMap((e) => (e.type === 'run:error' ? [e.message] : []))
// What the first run writes into the fixture.
const WRITTEN = readFileSync(new URL('./fixtures/inline-snapshots/receipt.written.txt', import.meta.url), 'utf8')

feature('Inline snapshots', () => {
  intent('the first run writes each value into its call, and the next run checks it')
    .given(aProject('inline-snapshots'))
    .when('running twice', async ({ dir }) => ({ dir, first: await runEvents(dir, ['receipt.intent.ts']), second: await runEvents(dir, ['receipt.intent.ts']) }))
    .then('the first run passes and reports what it wrote', ({ first }) =>
      expect(end(first.events)).toMatchObject({ passed: 3, failed: 0, snapshots: { written: 4, updated: 0, obsolete: 0, removed: 0 } }),
    )
    .and('the values sit in the source, indented under their call, with backticks, ${ and \\ escaped', ({ dir }) => expect(source(dir)).toBe(WRITTEN))
    .and('the second run passes without touching anything', ({ second }) => {
      expect(end(second.events)).toMatchObject({ passed: 3, failed: 0 })
      expect(end(second.events).snapshots).toBeUndefined()
    })

  intent('a changed value fails with a diff at the call, and -u rewrites it in place')
    .given(aProject('inline-snapshots'))
    .and('written snapshots', async ({ dir }) => void (await runEvents(dir, ['receipt.intent.ts'])))
    .when('the total changes', async ({ dir }) => ({ failing: await cli(dir, ['receipt.intent.ts', '--reporter', 'compact'], { TOTAL: '40' }) }))
    .and('running with -u', async ({ dir }) => ({
      updated: await runEvents(dir, ['receipt.intent.ts', '-u'], { TOTAL: '40' }),
      after: await runEvents(dir, ['receipt.intent.ts'], { TOTAL: '40' }),
    }))
    .then('the failure names the call site and shows the diff', ({ failing }) => {
      expect(failing.code).toBe(1)
      expect(failing.stdout).toContain('inline snapshot at receipt.intent.ts:7:53 does not match. If the change is intended, run with -u')
      expect(failing.stdout).toContain('-   total: 43.2\n      +   total: 40')
    })
    .and('-u updates the three changed values and nothing else', ({ updated, dir }) => {
      expect(end(updated.events)).toMatchObject({ failed: 0, snapshots: { written: 0, updated: 3 } })
      expect(source(dir)).toBe(WRITTEN.replace('total: 43.2', 'total: 40').replace('Total: $43.2', 'Total: $40').replace('(`43.2`)', '(`40`)'))
    })
    .and('the next run passes', ({ after }) => expect(end(after.events)).toMatchObject({ passed: 3, failed: 0 }))

  intent('CI fails on an empty inline snapshot instead of writing it')
    .given(aProject('inline-snapshots'))
    .when('running in CI', async ({ dir }) => ({ dir, run: await runEvents(dir, ['receipt.intent.ts'], { CI: '1' }) }))
    .then('the run fails', ({ run }) => expect(end(run.events)).toMatchObject({ passed: 0, failed: 3 }))
    .and('the file is untouched', ({ dir }) => expect(source(dir)).not.toContain('toMatchInlineSnapshot(`'))

  intent('only the final attempt of a retried intent is written')
    .given(aProject('inline-snapshots'))
    .when('running with a retry', async ({ dir }) => ({ dir, run: await runEvents(dir, ['retried.intent.ts', '--retries', '1']) }))
    .then('the final value is in the source', ({ dir }) =>
      expect(source(dir, 'retried.intent.ts')).toContain("expect(t.attempt === 1 ? 'first attempt' : 'final attempt').toMatchInlineSnapshot(`final attempt`)"),
    )

  intent('one call that sees different values (a table) is reported, not written')
    .given(aProject('inline-snapshots'))
    .when('running the table', async ({ dir }) => ({ dir, run: await runEvents(dir, ['table.intent.ts']) }))
    .then('the run fails and says why', ({ run }) => {
      expect(run.code).toBe(1)
      expect(loadErrors(run.events)).toEqual(['inline snapshot at table.intent.ts:3:64 got 2 different values (a loop or a table?). It was not written: use toMatchSnapshot there'])
    })
    .and('the file is untouched', ({ dir }) => expect(source(dir, 'table.intent.ts')).toContain('expect(value).toMatchInlineSnapshot())'))

  intent('the literal round-trips any string, at any indentation', () => {
    const values = ['', 'plain', 'a\nb', '\nleading', 'trailing\n', '  indented\n    more', 'tab\tand `tick` ${x} \\ $ \\`', 'blank\n\nlines', 'crlf\r\nkept as written']
    for (const value of values)
      for (const indent of ['', '  ', '\t\t']) {
        const literal = renderInline(value, indent)
        // What the template literal evaluates to, as the matcher receives it.
        const cooked = new Function(`return ${literal}`)() as string
        expect(readInline(cooked)).toBe(value.replace(/\r\n/g, '\n'))
      }
  })

  intent('the rewrite only touches plain literals at the call', () => {
    const src = "x.toMatchInlineSnapshot(`a`)\ny.toMatchInlineSnapshot(`${dynamic}`)\nz.notIt()\n"
    const { code, failed } = rewriteInline(src, [
      { line: 1, column: 3, value: 'b' },
      { line: 2, column: 3, value: 'c' },
      { line: 3, column: 3, value: 'd' },
      { line: 9, column: 1, value: 'e' },
    ])
    expect(code).toBe("x.toMatchInlineSnapshot(`b`)\ny.toMatchInlineSnapshot(`${dynamic}`)\nz.notIt()\n")
    expect(failed.map((f) => [f.line, f.reason])).toEqual([
      [2, 'the snapshot is not a plain literal'],
      [3, 'the call is no longer there'],
      [9, 'the call is no longer there'],
    ])
  })
})

intent('thrown error snapshots write messages, compare them and update inline source')
  .given(aProject('inline-snapshots'))
  .and('throwing assertions', ({ dir }) => writeFileSync(join(dir, 'errors.intent.ts'), `import { intent, expect } from 'intended'
const fail = () => { throw new Error(process.env.MESSAGE ?? 'bad input') }
intent('stored error', () => expect(fail).toThrowErrorMatchingSnapshot())
intent('inline error', () => expect(fail).toThrowErrorMatchingInlineSnapshot())
intent('must throw', () => {
  expect(() => expect(() => {}).toThrowErrorMatchingSnapshot()).toThrow('to throw')
  expect(() => expect(() => {}).toThrowErrorMatchingInlineSnapshot()).toThrow('to throw')
})
`))
  .when('writing, checking, mismatching and updating', async ({ dir }) => ({
    written: await runEvents(dir, ['errors.intent.ts', '-u']),
    checked: await runEvents(dir, ['errors.intent.ts']),
    mismatch: await runEvents(dir, ['errors.intent.ts'], { MESSAGE: 'changed' }),
    updated: await runEvents(dir, ['errors.intent.ts', '-u'], { MESSAGE: 'changed' }),
    after: await runEvents(dir, ['errors.intent.ts'], { MESSAGE: 'changed' }),
  }))
  .then('both kinds write and pass on subsequent runs', ({ written, checked, updated, after }) => {
    for (const run of [written, checked, updated, after]) {
      expect(run.code).toBe(0)
      expect(end(run.events)).toMatchObject({ passed: 3, failed: 0 })
    }
    expect(end(written.events).snapshots).toMatchObject({ written: 2 })
    expect(end(updated.events).snapshots).toMatchObject({ updated: 2 })
  })
  .and('changed messages fail both snapshot checks', ({ mismatch }) => expect(end(mismatch.events)).toMatchObject({ failed: 2 }))
  .and('only the message is written, including into the new matcher call', ({ dir }) => {
    expect(source(dir, 'errors.intent.ts')).toContain('toThrowErrorMatchingInlineSnapshot(`changed`)')
    const stored = readFileSync(join(dir, '__snapshots__/errors.intent.ts.snap.md'), 'utf8')
    expect(stored).toContain('changed')
    expect(stored).not.toContain('Error:')
  })
