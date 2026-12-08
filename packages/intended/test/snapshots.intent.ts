import { readFileSync, existsSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { intent, feature, expect } from 'intended'
import { parseSnapshots, renderSnapshots, serialize } from '../src/snapshots.ts'
import { aProject, cli, copyFixture, removeDir, runEvents } from './helpers.ts'

const SNAP = '__snapshots__/receipt.intent.ts.snap.md'
const read = (dir: string) => readFileSync(join(dir, SNAP), 'utf8')
const end = (events: Array<{ type: string }>) => events.at(-1) as { type: 'run:end'; passed: number; failed: number; snapshots?: Record<string, number> }

feature('Snapshots', () => {
  intent('the first run writes snapshots and the next run checks them')
    .given(aProject('snapshots'))
    .when('running twice', async ({ dir }) => ({ dir, first: await runEvents(dir), second: await runEvents(dir) }))
    .then('the first run passes and reports what it wrote', ({ first }) =>
      expect(end(first.events)).toMatchObject({ passed: 2, failed: 0, snapshots: { written: 4, updated: 0, obsolete: 0, removed: 0 } }),
    )
    .and('the second run passes without touching anything', ({ second }) => {
      expect(end(second.events)).toMatchObject({ passed: 2, failed: 0 })
      expect(end(second.events).snapshots).toBeUndefined()
    })
    .and('the file is readable Markdown: sorted keys, sorted object keys, strings verbatim', ({ dir }) => {
      const text = read(dir)
      expect(text.startsWith('# Snapshots for `receipt.intent.ts`\n')).toBe(true)
      expect([...text.matchAll(/^## (.+)$/gm)].map((m) => m[1])).toEqual([
        'checkout > the receipt #1',
        'checkout > the receipt #2',
        'checkout > the receipt #text',
        'markdown with fences #1',
      ])
      expect(text).toContain('## checkout > the receipt #text\n\n```\nOrder 7\nTotal: $43.2\n\n```\n')
      expect(text).toContain("  at: 1970-01-01T00:00:00.000Z,\n  id: 7,\n")
      expect(text).toContain('````\n```js\nx\n```\n````')
    })

  intent('a changed value fails with a diff, and -u accepts it')
    .given(aProject('snapshots'))
    .and('stored snapshots', async ({ dir }) => void (await runEvents(dir)))
    .when('the total changes', async ({ dir }) => ({ dir, failing: await cli(dir, ['--reporter', 'compact'], { TOTAL: '40' }) }))
    .and('running with -u', async ({ dir }) => ({ updated: await runEvents(dir, ['-u'], { TOTAL: '40' }), after: await runEvents(dir, [], { TOTAL: '40' }) }))
    .then('the run failed', ({ failing }) => expect(failing.code).toBe(1))
    .and('the failure names the snapshot and shows the line diff', ({ failing }) => {
      expect(failing.stdout).toContain('snapshot "checkout > the receipt #1" does not match. If the change is intended, run with -u')
      expect(failing.stdout).toContain('-   total: 43.2\n      +   total: 40\n')
      expect(failing.stdout).toContain('- Total: $43.2\n      + Total: $40\n')
    })
    .and('-u updated exactly the two changed snapshots', ({ updated }) =>
      expect(end(updated.events)).toMatchObject({ failed: 0, snapshots: { written: 0, updated: 2, obsolete: 0, removed: 0 } }),
    )
    .and('the new values stick', ({ after, dir }) => {
      expect(end(after.events)).toMatchObject({ passed: 2, failed: 0 })
      expect(read(dir)).toContain('Total: $40')
    })

  intent('snapshots of a deleted intent are reported, then removed with -u')
    .given(aProject('snapshots'))
    .and('stored snapshots', async ({ dir }) => void (await runEvents(dir)))
    .when('the markdown intent is gone', async ({ dir }) => ({ dir, report: await runEvents(dir, [], { DROP: '1' }), remove: await runEvents(dir, ['-u'], { DROP: '1' }) }))
    .then('a normal run only reports it', ({ report }) =>
      expect(end(report.events)).toMatchObject({ failed: 0, snapshots: { obsolete: 1, removed: 0 } }),
    )
    .and('-u removes it and keeps the rest', ({ remove, dir }) => {
      expect(end(remove.events)).toMatchObject({ snapshots: { obsolete: 0, removed: 1 } })
      expect(read(dir)).not.toContain('markdown with fences')
      expect(read(dir)).toContain('checkout > the receipt #1')
    })

  intent('a filtered run never calls snapshots of unselected intents obsolete')
    .given(aProject('snapshots'))
    .and('stored snapshots', async ({ dir }) => void (await runEvents(dir)))
    .when('running only one intent', async ({ dir }) => ({ run: await runEvents(dir, ['--grep', 'markdown', '-u']) }))
    .then('nothing is obsolete or removed', ({ run }) => expect(end(run.events).snapshots).toBeUndefined())

  intent('CI fails on a missing snapshot instead of writing it')
    .given(aProject('snapshots'))
    .when('running in CI', async ({ dir }) => ({ dir, run: await cli(dir, ['--reporter', 'compact'], { CI: '1' }) }))
    .then('the run fails', ({ run }) => expect(run.code).toBe(1))
    .and('it says how to fix it', ({ run }) =>
      expect(run.stdout).toContain('snapshot "checkout > the receipt #1" is missing. CI does not write snapshots: run `intended -u` locally and commit receipt.intent.ts.snap.md'),
    )
    .and('no file was written', ({ dir }) => expect(existsSync(join(dir, SNAP))).toBe(false))

  intent('parallel intents produce the same file as a serial run')
    .given(aProject('snapshots'))
    .when('writing with intent isolation across two processes', async ({ dir }) => {
      await runEvents(dir, ['--isolation', 'intent', '--pool', 'processes', '--workers', '2'])
      return { parallel: read(dir) }
    })
    .and('a serial run of another copy', async (_, t) => {
      const other = copyFixture('snapshots')
      t.cleanup(() => removeDir(other))
      await runEvents(other, ['--isolation', 'serial'])
      return { serial: read(other) }
    })
    .then('the files are identical', ({ parallel, serial }) => expect(parallel).toBe(serial))

  intent('the format round-trips any string', () => {
    const values = new Map([
      ['empty', ''],
      ['newline only', '\n'],
      ['trailing newline', 'a\n'],
      ['no trailing newline', 'a'],
      ['fences inside', 'x\n```\n````\ny'],
      ['heading-like lines', '## not a key\n```'],
    ])
    expect(parseSnapshots(renderSnapshots('a.intent.ts', values))).toEqual(values)
    expect(parseSnapshots(renderSnapshots('a.intent.ts', values).replaceAll('\n', '\r\n'))).toEqual(values)
  })

  intent('values serialize deterministically', () => {
    expect(serialize({ b: 1, a: [new Map([['k', 1]])] })).toBe(serialize({ a: [new Map([['k', 1]])], b: 1 }))
    expect(serialize('raw\ntext')).toBe('raw\ntext')
  })

  intent('edge cases: carriage returns, names with #, retried intents, filtered updates')
    .given(aProject('snapshots'))
    .and('intents that hit each edge', ({ dir }) =>
      writeFileSync(
        join(dir, 'edges.intent.ts'),
        `import { intent, expect } from 'intended'
intent('crlf', () => expect('line1\\r\\nline2').toMatchSnapshot())
intent('named', () => expect(1).toMatchSnapshot('step #2'))
intent('retried', (_, t) => {
  expect(t.attempt === 1 ? 'first attempt' : 'final attempt').toMatchSnapshot()
  if (t.attempt === 1) throw new Error('flaky')
})
`,
      ),
    )
    .when('writing with a retry, checking, then updating only one intent', async ({ dir }) => ({
      dir,
      written: await runEvents(dir, ['edges.intent.ts', '--retries', '1']),
      checked: await runEvents(dir, ['edges.intent.ts', '--grep', 'crlf|named']),
      filtered: await runEvents(dir, ['edges.intent.ts', '--grep', 'crlf', '-u']),
    }))
    .then('each snapshot is counted once', ({ written }) => expect(end(written.events).snapshots).toEqual({ written: 3, updated: 0, obsolete: 0, removed: 0 }))
    .and('only the final attempt is stored', ({ dir }) => {
      const text = readFileSync(join(dir, '__snapshots__/edges.intent.ts.snap.md'), 'utf8')
      expect(text).toContain('final attempt')
      expect(text).not.toContain('first attempt')
    })
    .and('a string with \\r\\n matches itself, stored escaped', ({ checked, dir }) => {
      expect(end(checked.events)).toMatchObject({ passed: 2, failed: 0 })
      expect(readFileSync(join(dir, '__snapshots__/edges.intent.ts.snap.md'), 'utf8')).toContain("'line1\\r\\nline2'")
    })
    .and('-u on a filtered run keeps snapshots of intents that did not run, even with # in the name', ({ filtered, dir }) => {
      expect(end(filtered.events).snapshots).toBeUndefined()
      expect(parseSnapshots(readFileSync(join(dir, '__snapshots__/edges.intent.ts.snap.md'), 'utf8')).get('named #step #2')).toBe('1')
    })
})
