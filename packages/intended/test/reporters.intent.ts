import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { intent, expect, feature } from 'intended'
import { aProject, cli, finalEnd, normalize, runEvents, stepsOf } from './helpers.ts'

const GOLDEN = fileURLToPath(new URL('./golden/', import.meta.url))

/** Compares with a golden file. `UPDATE_GOLDEN=1` rewrites it. */
function matchesGolden(name: string, actual: string) {
  const path = join(GOLDEN, name)
  if (process.env.UPDATE_GOLDEN || !existsSync(path)) writeFileSync(path, actual)
  expect(actual).toBe(readFileSync(path, 'utf8'))
}

feature('Golden output', () => {
  intent.each([
    { reporter: 'compact', file: 'compact.txt' },
    { reporter: 'tree', file: 'tree.txt' },
    { reporter: 'junit', file: 'junit.xml' },
    { reporter: 'teamcity', file: 'teamcity.txt' },
  ])('the $reporter reporter output is stable')
    .given(aProject('basic'))
    .when('running with --reporter $reporter', async ({ dir, reporter }) => ({ out: await cli(dir, ['--reporter', reporter, '--isolation', 'serial']) }))
    .then('it matches the golden file', ({ out, file }) => matchesGolden(file, normalize(out.stdout).replace(/duration='\d+'/g, "duration='N'").replace(/version='[^']*'/, "version='X'")))

  intent('the spec command output is stable')
    .given(aProject('basic'))
    .when('running intended spec', async ({ dir }) => ({ out: await cli(dir, ['spec']) }))
    .then('it matches the golden file', ({ out }) => matchesGolden('spec.md', out.stdout))
})

feature('Compact reporter', () => {
  intent('a green run is a single line')
    .given(aProject('basic'))
    .when('running only passing intents', async ({ dir }) => ({ out: await cli(dir, ['--reporter', 'compact', '--grep', 'adding']) }))
    .then('one line', ({ out }) => expect(normalize(out.stdout)).toBe('✓ 2 passed (2) in Nms\n'))

  intent('failure output includes test output, context and the rerun command')
    .given(aProject('basic'))
    .when('running the failing intent', async ({ dir }) => ({ out: await cli(dir, ['--reporter', 'compact', '--grep', 'withdrawing']) }))
    .then('captured console output is shown', ({ out }) => expect(out.stdout).toContain('  output:\n    receipts so far: 0'))
    .and('context is rendered compactly', ({ out }) => expect(out.stdout).toContain('  context: { account: Account { balance: 70, receipts: [] } }'))
    .and('the rerun command is printed', ({ out }) => expect(out.stdout).toContain("  rerun: intended run --id 'account.intent.ts::withdrawing cash'"))

  intent('NO_COLOR is respected and FORCE_COLOR enables color')
    .given(aProject('basic'))
    .when('running with FORCE_COLOR', async ({ dir }) => ({ out: await cli(dir, ['--reporter', 'compact', '--grep', 'withdrawing'], { FORCE_COLOR: '1', NO_COLOR: '' }) }))
    .then('ANSI codes are present', ({ out }) => expect(out.stdout).toContain('\x1b[31m'))
})

feature('Event locations', () => {
  const LOC = /^[\w./-]+\.intent\.ts:\d+:\d+$/
  const line = (loc: string | undefined) => Number(loc?.split(':')[1])

  intent('intent:start carries the intent location and its features')
    .given(aProject('basic'))
    .when('running with the ndjson reporter', async ({ dir }) => ({ run: await runEvents(dir) }))
    .then('every intent:start has the loc of its intent:end', ({ run }) => {
      const starts = run.events.filter((e) => e.type === 'intent:start')
      expect(starts.length).toBeGreaterThan(0)
      for (const s of starts) {
        expect(s.loc).toMatch(LOC)
        expect(s.loc).toBe(finalEnd(run.events, s.title).loc)
      }
    })
    .and('an intent inside a feature lists its features', ({ run }) => {
      const start = run.events.find((e) => e.type === 'intent:start' && e.title === 'a statement lists the balance')
      expect(start).toMatchObject({ features: ['Statements'] })
    })
    .and('an intent outside any feature has no features key', ({ run }) => {
      const start = run.events.find((e) => e.type === 'intent:start' && e.title === 'withdrawing cash')
      expect(start && 'features' in start).toBe(false)
    })

  intent('step:end carries the step location')
    .given(aProject('basic'))
    .when('running with the ndjson reporter', async ({ dir }) => ({ run: await runEvents(dir) }))
    .then('each step points at its own line', ({ run }) => {
      const steps = stepsOf(run.events, 'withdrawing cash')
      for (const s of steps) expect(s.loc).toMatch(LOC)
      expect(steps.map((s) => line(s.loc))).toEqual([16, 17, 18, 19])
    })
})

feature('File outputs', () => {
  intent('several reporters can run at once, writing to files')
    .given(aProject('basic'))
    .when('running compact plus junit and ndjson files', async ({ dir }) => ({
      out: await cli(dir, ['--reporter', 'compact', '--reporter', 'junit=reports/junit.xml', '--reporter', 'ndjson=reports/events.ndjson']),
    }))
    .then('stdout has the compact output', ({ out }) => expect(out.stdout).toContain('1 failed'))
    .and('the junit file exists', ({ dir }) => expect(readFileSync(join(dir, 'reports/junit.xml'), 'utf8')).toContain('<testsuites name="intended"'))
    .and('the ndjson file ends with run:end', ({ dir }) => {
      const lines = readFileSync(join(dir, 'reports/events.ndjson'), 'utf8').trim().split('\n')
      expect(JSON.parse(lines.at(-1)!)).toMatchObject({ type: 'run:end', status: 'failed' })
    })
})

feature('HTML report', () => {
  intent('--reporter html writes a portable folder with escaped text and copied artifacts')
    .given(aProject('basic'))
    .and('an intent with markup in its title and an attachment', ({ dir }) =>
      writeFileSync(
        join(dir, 'markup.intent.ts'),
        `import { writeFileSync } from 'node:fs'
import { intent, artifactPath } from 'intended'
intent('renders <img src=x onerror=alert(1)>', (_, t) => {
  const file = artifactPath(t, 'notes.txt')
  writeFileSync(file, 'hello')
  t.attach('notes', file)
  throw new Error('</script><script>alert(2)</script>')
})
`,
      ),
    )
    .when('running with html=out/report', async ({ dir }) => ({ dir, res: await cli(dir, ['--reporter', 'html=out/report']) }))
    .then('it says where the report is', ({ res, dir }) => expect(res.stdout).toBe(`html report: ${join(dir, 'out/report/index.html')}\n`))
    .and('user text is escaped', ({ dir }) => {
      const html = readFileSync(join(dir, 'out/report/index.html'), 'utf8')
      expect(html).toContain('renders &lt;img src=x onerror=alert(1)&gt;')
      expect(html).toContain('&lt;/script&gt;&lt;script&gt;alert(2)&lt;/script&gt;')
      expect(html).not.toContain('<img src=x')
      expect(html.match(/<script>/g)).toHaveLength(1)
    })
    .and('artifacts are copied next to it and linked relatively', ({ dir }) => {
      expect(readFileSync(join(dir, 'out/report/artifacts/1-notes.txt'), 'utf8')).toBe('hello')
      expect(readFileSync(join(dir, 'out/report/index.html'), 'utf8')).toContain('<a href="artifacts/1-notes.txt" download>notes</a>')
    })
})

intent('a retried intent shows only the final attempt output')
  .given(aProject('basic'))
  .and('an intent that logs and fails twice', ({ dir }) =>
    writeFileSync(join(dir, 'retry.intent.ts'), "import { intent } from 'intended'\nintent('logs', (_, t) => {\n  console.log(`attempt ${t.attempt}`)\n  throw new Error('no')\n})\n"),
  )
  .when('running it with a retry', async ({ dir }) => ({ res: await cli(dir, ['retry.intent.ts', '--reporter', 'compact', '--retries', '1']) }))
  .then('the output block has attempt 2 only', ({ res }) => {
    expect(res.stdout).toContain('  output:\n    attempt 2\n')
    expect(res.stdout).not.toContain('attempt 1')
  })

intent('--reporter html never deletes a folder it did not write')
  .given(aProject('basic'))
  .and('a folder with the user\'s files', ({ dir }) => {
    mkdirSync(join(dir, 'docs'))
    writeFileSync(join(dir, 'docs/guide.md'), 'keep me')
  })
  .when('pointing the report at it', async ({ dir }) => ({ res: await cli(dir, ['--reporter', 'html=docs']) }))
  .then('it refuses with a usage error before running', ({ res }) => {
    expect(res.code).toBe(2)
    expect(res.stderr).toContain('is not empty and does not hold an Intended report')
  })
  .and('the files are untouched', ({ dir }) => expect(readFileSync(join(dir, 'docs/guide.md'), 'utf8')).toBe('keep me'))
