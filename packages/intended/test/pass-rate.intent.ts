import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { intent, expect } from 'intended'
import { run } from 'intended/api'
import { cli, finalEnd, runEvents, tempProject } from './helpers.ts'

const SOURCE = `import { intent, expect } from 'intended'
intent('all pass', () => {})
intent('nine pass', (_, t) => expect(t.attempt).not.toBe(1))
intent('six pass', (_, t) => expect(t.attempt).toBeLessThan(7))
intent('skip', (_, t) => t.skip())
intent('skips then passes', (_, t) => { if (t.attempt <= 5) t.skip() })
intent.skip('static skip', () => {})
intent.todo('todo')
`

for (const pool of ['threads', 'processes']) {
  intent(`repeat pass rates determine final status and exit code (${pool})`, async (_, t) => {
    const dir = tempProject(t)
    writeFileSync(join(dir, 'rates.intent.ts'), SOURCE)
    const args = ['--pool', pool, '--repeat', '10', '--pass-rate', '0.9']
    const result = await runEvents(dir, args)
    expect(result.code).toBe(1)
    expect(finalEnd(result.events, 'all pass')).toMatchObject({ status: 'passed', attempt: 10 })
    expect(finalEnd(result.events, 'nine pass')).toMatchObject({ status: 'flaky', attempt: 10 })
    const failed = finalEnd(result.events, 'six pass')
    expect(failed).toMatchObject({ status: 'failed', error: { message: 'passed 6 of 10 attempts; requires a pass rate of 90%' } })
    // Skipped and todo attempts did not run, so they neither pass nor fail the rate.
    for (const title of ['skip', 'static skip']) expect(finalEnd(result.events, title).status).toBe('skipped')
    expect(finalEnd(result.events, 'todo').status).toBe('todo')
    expect(finalEnd(result.events, 'skips then passes').status).toBe('passed')
    expect(failed.rerun).toContain('--repeat 10 --pass-rate 0.9')
    const rerunArgs = failed.rerun!.replace(/^intended run /, '').match(/'[^']*'|\S+/g)!.map(s => s.replace(/^'|'$/g, ''))
    expect((await runEvents(dir, rerunArgs)).code).toBe(1)
    expect((await runEvents(dir, [...args, '--grep', 'nine pass'])).code).toBe(0)
    const legacy = await runEvents(dir, ['--pool', pool, '--repeat', '10', '--grep', 'six pass'])
    expect(legacy.code).toBe(0)
    expect(finalEnd(legacy.events, 'six pass').status).toBe('flaky')
    const printed = await cli(dir, [...args, '--grep', 'six pass', '--reporter', 'compact'])
    expect(printed.stdout).toContain(failed.rerun!)
    expect(printed.stdout).toContain('passed 6 of 10 attempts; requires a pass rate of 90%')
    writeFileSync(join(dir, 'intended.config.ts'), 'export default { passRate: 0.9 }')
    expect((await runEvents(dir, ['--grep', 'all pass'])).code).toBe(0)
    expect((await runEvents(dir, ['--repeat', '10', '--grep', 'six pass'])).code).toBe(1)
  })
}

intent('pass rate rejects invalid CLI, config and API values as usage errors', async (_, t) => {
  const dir = tempProject(t)
  writeFileSync(join(dir, 'rates.intent.ts'), SOURCE)
  for (const value of ['0', '-1', '1.01', 'NaN', 'Infinity', 'no', '']) {
    const result = await cli(dir, ['--repeat', '10', `--pass-rate=${value}`])
    expect(result.code).toBe(2)
    expect(result.stdout + result.stderr).toContain('pass-rate must be a number greater than 0 and at most 1')
  }
  for (const args of [['--pass-rate', '0.9'], ['--repeat', '1', '--pass-rate', '0.9']]) {
    const result = await cli(dir, args)
    expect(result.code).toBe(2)
    expect(result.stdout + result.stderr).toContain('--pass-rate requires --repeat greater than 1')
  }
  expect((await run({ root: dir, repeat: 10, passRate: NaN })).exitCode).toBe(2)
  for (const repeat of [1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
    expect((await run({ root: dir, repeat, passRate: 0.9 })).exitCode).toBe(2)
  }
  writeFileSync(join(dir, 'intended.config.ts'), 'export default { passRate: 0 }')
  expect((await runEvents(dir, ['--repeat', '10'])).code).toBe(2)
})
