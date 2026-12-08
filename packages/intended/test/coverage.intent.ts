import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { intent, feature, expect } from 'intended'
import { aProject, cli } from './helpers.ts'

const TABLE = [
  'coverage       lines  branches  functions  uncovered lines',
  'src/math.ts    61.5%     50.0%      66.7%  12-13, 18-20',
  'src/other.ts    0.0%         -          -  1-3',
  'all files      50.0%     50.0%      66.7%',
  '',
].join('\n')

feature('Coverage', () => {
  intent.each([{ pool: 'threads' }, { pool: 'processes' }])('--coverage reports uncovered lines with $pool', (it, { pool }) =>
    it
      .given(aProject('coverage'))
      .when('running with --coverage', async ({ dir }) => ({ dir, res: await cli(dir, ['--coverage', '--reporter', 'compact', '--pool', pool]) }))
      .then('the run passes', ({ res }) => expect(res.code).toBe(0))
      .and('the table shows lines, branches and functions, lists the file no intent loads, and skips type-only lines', ({ res }) =>
        expect(res.stdout).toContain(TABLE),
      )
      .and('test files are not part of it', ({ res }) => expect(res.stdout).not.toContain('math.intent.ts'))
      .and('lcov is written for CI', ({ dir }) => {
        const lcov = readFileSync(join(dir, '.intended/coverage/lcov.info'), 'utf8')
        expect(lcov).toContain(`SF:${join(dir, 'src/math.ts')}\n`)
        expect(lcov).toContain('FN:6,add\nFN:10,divide\nFN:17,unused\nFNDA:1,add\nFNDA:1,divide\nFNDA:0,unused\nFNF:3\nFNH:2\n')
        expect(lcov).toContain('BRDA:11,2,0,-\n')
        expect(lcov).toContain('BRF:4\nBRH:2\n')
        expect(lcov).toContain('DA:12,0\n')
        expect(lcov).toContain('LF:13\nLH:8\nend_of_record\n')
      }),
  )

  intent('--coverage-min fails a green run below the threshold')
    .given(aProject('coverage'))
    .when('requiring 90%', async ({ dir }) => ({ res: await cli(dir, ['--coverage-min', '90', '--reporter', 'compact']) }))
    .then('exit code 1', ({ res }) => expect(res.code).toBe(1))
    .and('it says why', ({ res }) => expect(res.stdout).toContain('coverage 50.0% is below --coverage-min 90%'))

  intent('config exclude removes files from the report')
    .given(aProject('coverage'))
    .and('a config excluding src/other.ts', ({ dir }) =>
      writeFileSync(join(dir, 'intended.config.ts'), "export default { coverage: { exclude: ['src/other.ts'] } }\n"),
    )
    .when('running with --coverage', async ({ dir }) => ({ res: await cli(dir, ['--coverage', '--reporter', 'compact']) }))
    .then('only math.ts is reported', ({ res }) => {
      expect(res.stdout).not.toContain('src/other.ts')
      expect(res.stdout).toContain('all files     61.5%     50.0%      66.7%')
    })

  intent('coverage goes to stderr when stdout is an ndjson stream')
    .given(aProject('coverage'))
    .when('running with ndjson', async ({ dir }) => ({ res: await cli(dir, ['--coverage', '--reporter', 'ndjson']) }))
    .then('stdout is still pure ndjson', ({ res }) => {
      for (const line of res.stdout.trim().split('\n')) expect(() => JSON.parse(line)).not.toThrow()
    })
    .and('the table is on stderr', ({ res }) => expect(res.stderr).toContain(TABLE))
})
